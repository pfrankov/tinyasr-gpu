// Real WebGPU. Compare each batched token and frame against the serial WASM
// decoder on the same encoder outputs. Pass the same sample dir as catalog.mjs
// to exercise all language slots. No network downloads and no audio playback.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, webkit } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { catalog, spec } from './pinned.mjs';

const [samples, ...only] = process.argv.slice(2);
const languages = only.length ? only : samples ? catalog.models.flatMap(m => m.languages) : ['ru'];
const models = process.env.TINYASR_MODELS_DIR || '.cache';
const {server,url} = await serve();
const browser = await (process.env.BROWSER==='webkit' ? webkit.launch() :
  chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']}));
const errors=[];
try {
  for (const lang of languages) {
    const page = await browser.newPage();
    try {
      page.on('pageerror',e=>errors.push(e.message));
      await page.route(url+'batch', r=>r.fulfill({
        body:'<!doctype html><input type="file" multiple>',contentType:'text/html'
      }));
      await page.goto(url+'batch');
      await page.locator('input').setInputFiles([
        resolve(models,spec(lang).name+'.gz'),
        samples ? resolve(samples,lang+'.wav') : resolve('tests/fixtures/ru.wav'),
        resolve('tests/fixtures/ru.wav')
      ]);
      const result = await page.evaluate(async ({lang,pack})=>{
        const {default:init,TinyASR,AudioFile,Features}=await import('./tinyasr.js');
        await init();
        const [archive,speech,fixture]=document.querySelector('input').files;
        const {unpack}=await import('./weights.js');
        if (archive.size!==pack.gzipSize) throw Error('Unexpected archive size');
        const model=await unpack(pack,new Uint8Array(await archive.arrayBuffer()));
        if (lang==='ru') {
          // A direct WASM caller can bypass the JavaScript cache and loader.
          // Still reject a damaged tensor before reading any model metadata.
          model[model.length-1] ^= 1;
          const rejected = await TinyASR.load(model,lang,'webgpu').then(
            e=>{ e.free(); return false; }, e=>e.message.includes('SHA-256'));
          if (!rejected) throw Error('Missing WASM digest check');
          model[model.length-1] ^= 1;
        }
        const engine=await TinyASR.load(model,lang,'webgpu');
        const decoder=engine.take_decoder();
        const width=await engine.prepare_search(decoder,96);
        const base=new Uint8Array(await fixture.arrayBuffer());
        // Include a short tail and a near-limit sequence crossing 96 decoder
        // iterations, as well as a duplicate input within this batch.
        function clip(size,quiet=false) {
          const data=new Uint8Array(44+size*2);
          data.set(base.subarray(0,44));
          const view=new DataView(data.buffer);
          view.setUint32(4,data.length-8,true);
          view.setUint32(40,size*2,true);
          if (!quiet) for(let i=44;i<data.length;i+=base.length-44) {
            data.set(base.subarray(44,44+data.length-i),i);
          }
          return data;
        }
        const inputs=[];
        for(const bytes of [new Uint8Array(await speech.arrayBuffer()),clip(2560,true),clip(256000),clip(38549)]) {
          const audio=await AudioFile.open({read:async(a,b)=>bytes.subarray(a,b)},bytes.length);
          for(let w; (w=await audio.next_window());) {
            const samples=w.samples, levels=w.take_levels(), frames=w.into_frames();
            inputs.push(()=>Features.from_parts(samples,frames,levels));
          }
          audio.free();
        }
        inputs.push(inputs[0]);
        const expected=[];
        for(const input of inputs) {
          const encoded=await engine.encode(input());
          const samples=encoded.samples, levels=encoded.levels;
          const text=decoder.decode(encoded);
          expected.push({samples,levels:[...levels],text,frames:[...decoder.take_frames()]});
        }
        const batches=[inputs,inputs.slice(1,3)];
        // Exercise multiple full encoder groups and end on a partial group.
        if (['ru','am','es'].includes(lang)) {
          batches.push(Array.from({length:width-1},(_,i)=>inputs[i%inputs.length]));
        }
        const failures=[];
        for (const group of batches) {
          const results=await engine.recognize(group.map(create=>create()),decoder);
          if (results.length!==group.length) throw Error('Dropped a window');
          results.forEach((r,i)=>{
            const ref=expected[inputs.indexOf(group[i])];
            const out={samples:r.samples,levels:[...r.levels],text:r.text,frames:[...r.frames]};
            r.free();
            for(const field of Object.keys(ref)) if (JSON.stringify(ref[field])!==JSON.stringify(out[field])) {
              failures.push({window:i,field});
            }
          });
        }
        const backend=engine.backend;
        decoder.free(); engine.free();
        return {lang,backend,width,count:inputs.length,failures};
      },{lang,pack:spec(lang)});
      console.log(JSON.stringify(result));
      assert.equal(result.backend,'WebGPU');
      assert.ok(result.width>=result.count);
      assert.deepEqual(result.failures,[],lang);
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
} finally {
  await browser.close();
  server.close();
}
