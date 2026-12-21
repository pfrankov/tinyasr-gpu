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
        // Check actual submissions. A large beam pass can exceed the
        // device watchdog even when all bindings fit in memory.
        const pass=GPUComputePassEncoder.prototype;
        const pipeline=pass.setPipeline,dispatch=pass.dispatchWorkgroups;
        const submit=GPUQueue.prototype.submit,done=GPUQueue.prototype.onSubmittedWorkDone;
        let refining=false,pending=0,peak=0,submitted=0,completed=0,inFlight=0;
        pass.setPipeline=function(p){
          refining=p.label==='refine';
          return pipeline.call(this,p);
        };
        pass.dispatchWorkgroups=function(...args){
          if(refining) pending++;
          return dispatch.apply(this,args);
        };
        GPUQueue.prototype.submit=function(...args){
          if (pending) inFlight=Math.max(inFlight,++submitted-completed);
          peak=Math.max(peak,pending);
          pending=0;
          return submit.apply(this,args);
        };
        GPUQueue.prototype.onSubmittedWorkDone=async function(){
          const n=submitted;
          await done.call(this);
          completed=Math.max(completed,n);
        };
        const {default:init,TinyASR,AudioFile,Features,FeatureExtractor}=await import('./tinyasr.js');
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
        if (lang==='ru') {
          // The direct file reader and the detached feature worker must
          // lift the same quiet audio, without changing playback or peaks.
          const wav=clip(64000);
          const samples=new Int16Array(wav.buffer,44);
          for (let i=0;i<samples.length;i++) samples[i]>>=6;
          const pcm=Float32Array.from(samples,x=>x/32768);
          const same=(a,b)=>a.length===b.length && a.every((x,i)=>x===b[i]);
          let original;
          for (const beam of [1,4,5,1]) {
            const audio=await AudioFile.open({read:async(a,b)=>wav.subarray(a,b)},wav.length,lang,beam);
            const extractor=FeatureExtractor.create(false,beam);
            const file=await audio.next_window(), detached=extractor.extract(pcm);
            const levels=file.take_levels(), frames=file.into_frames();
            if(!same(levels,detached.take_levels()) || !same(frames,detached.into_frames()) ||
               pcm.some((x,i)=>x!==samples[i]/32768)) throw Error('Inconsistent file features');
            original??={levels,frames};
            if(!same(levels,original.levels) || same(frames,original.frames)!==(beam===1))
              throw Error('Quiet speech must change only the second pass features');
            audio.free(); extractor.free();
          }
        }
        const inputs=[];
        for(const bytes of [new Uint8Array(await speech.arrayBuffer()),clip(2560,true),clip(256000),clip(38549),clip(320000)]) {
          const audio=await AudioFile.open({read:async(a,b)=>bytes.subarray(a,b)},bytes.length);
          for(let w; (w=await audio.next_window());) {
            const samples=w.samples, levels=w.take_levels(), frames=w.into_frames();
            if (bytes.length===44+2*320000 && samples!==320000) throw Error('Split a 20 s file');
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
        // Reuse the prepared device with and without a vocabulary. A blank
        // must still be allowed to win, and margins refer to UTF-16 units.
        const dictionary=expected[0].text.slice(0,72)+'\nWebGPU\nМарина\n東京\nİstanbul';
        for (const terms of [dictionary,'']) {
          decoder.configure(terms,1);
          const check=inputs[0];
          const text=decoder.decode(await engine.encode(check()));
          const frames=decoder.take_frames(), margins=decoder.take_margins();
          const substitutions=decoder.take_substitutions();
          if (!terms && text!==expected[0].text) failures.push({field:'reset'});
          const [x]=await engine.recognize([check()],decoder);
          const scores=x.margins, times=x.frames;
          const second=x.take_substitutions();
          if (substitutions.length!==second.length || second.some((n,i)=>n!==substitutions[i]) ||
              x.take_substitutions().length || decoder.take_substitutions().length)
            failures.push({field:'greedy substitutions',terms:Boolean(terms)});
          if (x.text!==text || frames.length!==text.length || times.length!==text.length ||
              frames.some((t,i)=>t!==times[i]) || margins.length!==text.length || scores.length!==text.length ||
              scores.some((v,i)=>v>127 || Math.abs(v-margins[i])>1)) failures.push({field:'hints or margins'});
          x.free();
        }
        // Changing the beam changes the layout of resident GPU state.
        // Switch back on the same device and compare to the serial decoder.
        for (const beam of [4,5,4]) {
          decoder.configure('',beam);
          const silentClip=clip(48000,true);
          const silence=await AudioFile.open({read:async(a,b)=>silentClip.subarray(a,b)},silentClip.length);
          const quiet=decoder.decode(await engine.encode(await silence.next_window()));
          silence.free();
          if (/[\p{L}\p{N}]/u.test(quiet)) failures.push({field:'silence',quiet});
          const encoded=await engine.encode(inputs[0]());
          const samples=encoded.samples, levels=encoded.levels;
          const projection=encoded.into_projection();
          const refined=decoder.decode_projection(projection);
          function candidates(source) {
            const paths=source.take_candidates().map(c=>{
              const {text,frames,margins,gap}=c;
              c.free();
              return {text,frames,margins,gap};
            });
            if (paths.length>=beam || new Set(paths.map(p=>p.text)).size!==paths.length ||
                paths.some((p,i)=>!p.text || !Number.isFinite(p.gap) || p.gap<0 ||
                  (i && paths[i-1].gap>p.gap) || p.frames.length!==p.text.length ||
                  p.margins.length!==p.text.length || p.frames.some((f,j)=>f>=projection.length/512 || (j && f<p.frames[j-1]))) ||
                source.take_candidates().length) throw Error('Invalid final beam alternatives');
            return paths;
          }
          const cpuPaths=candidates(decoder);
          const timings=decoder.take_frames(), evidence=decoder.take_margins();
          if (!samples||!levels.length||!refined.trim()||timings.length!==refined.length||
              evidence.length!==refined.length||timings.some((t,i)=>t>=projection.length/512 || (i && timings[i-1]>t))||
              evidence.some(s=>s>127)||decoder.decode(await engine.encode(inputs[0]()))!==refined) {
            failures.push({field:'beam '+beam});
          }
          const beamWidth=await engine.prepare_search(decoder,beam===5?96:48);
          if (beamWidth>72 || (beam===4 && beamWidth>48)) throw Error('Beam batch exceeded the device budget');
          if (beam===5 && (lang==='ru'||lang==='am')) {
            // A final emission past 20.48 s crosses the old nine-bit clock.
            const wave=clip(24*16000);
            const file=await AudioFile.open({read:async(a,b)=>wave.subarray(a,b)},wave.length,lang,beam);
            file.refine(new Uint32Array());
            const input=await file.next_window();
            if (input.samples!==24*16000 || await file.next_window()) throw Error('Split the full Improve window');
            file.free();
            const levels=input.take_levels(),frames=input.into_frames();
            const make=()=>Features.from_parts(24*16000,frames,levels);
            const ref=decoder.decode(await engine.encode(make()));
            const times=decoder.take_frames(),scores=decoder.take_margins();
            if (lang==='ru' && !(times.at(-1)>511)) throw Error('Missing late speech');
            const [result,...rest]=await engine.recognize(
              [make(),...Array.from({length:beamWidth-1},()=>inputs[1]())],decoder);
            if (rest.length!==beamWidth-1) throw Error('Dropped a review window');
            for (const short of rest) {
              if (short.text.trim()) throw Error('Long-window data leaked into silence');
              short.free();
            }
            const framesGPU=result.frames,scoresGPU=result.margins;
            if (result.text!==ref || times.length!==framesGPU.length || scores.length!==scoresGPU.length ||
                times.some((t,i)=>t!==framesGPU[i]) || scores.some((x,i)=>Math.abs(x-scoresGPU[i])>1))
              failures.push({field:'24 s clock or margin',lang});
            result.free();
          }
          const [gpuBeam]=await engine.recognize([inputs[0]()],decoder);
          if(gpuBeam.text!==refined||gpuBeam.frames.length!==timings.length ||
            gpuBeam.frames.some((f,i)=>f!==timings[i]))failures.push({field:'device beam',actual:gpuBeam.text,expected:refined});
          const gpuPaths=candidates(gpuBeam);
          if(lang==='ru' && (gpuPaths.length===0 || gpuPaths.length!==cpuPaths.length ||
            gpuPaths.some((p,i)=>p.text!==cpuPaths[i].text || Math.abs(p.gap-cpuPaths[i].gap)>.05 ||
               p.frames.some((frame,j)=>frame!==cpuPaths[i].frames[j]) ||
               p.margins.some((score,j)=>Math.abs(score-cpuPaths[i].margins[j])>1)))) {
            failures.push({field:'beam alternatives',cpu:cpuPaths.map(p=>p.gap),gpu:gpuPaths.map(p=>p.gap)});
          }
          gpuBeam.free();
          decoder.configure(dictionary,beam);
          const withHints=decoder.decode_projection(projection);
          const hintFrames=decoder.take_frames(), hintScores=decoder.take_margins();
          const [hinted,trailing]=await engine.recognize([inputs[0](),inputs[1]()],decoder);
          const scores=hinted.margins, times=hinted.frames;
          if(hinted.text!==withHints || times.length!==withHints.length ||
            scores.length!==withHints.length || times.some((f,i)=>f!==hintFrames[i]) ||
            scores.some((s,i)=>Math.abs(s-hintScores[i])>1) || trailing.text.trim()) {
            failures.push({field:'beam, dictionary or margins',actual:hinted.text,expected:withHints});
          }
          if(candidates(trailing).length) failures.push({field:'silent alternatives'});
          hinted.free(); trailing.free();
        }
        decoder.configure('',1);
        await engine.prepare_search(decoder,96);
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
        return {lang,backend,width,count:inputs.length,peak,inFlight,failures};
      },{lang,pack:spec(lang)});
      console.log(JSON.stringify(result));
      assert.equal(result.backend,'WebGPU');
      assert.ok(result.peak>0 && result.peak<=8,'Unbounded or missing beam submission');
      assert.equal(result.inFlight,1,'Beam submissions must wait for earlier work');
      assert.ok(result.width>=result.count);
      assert.deepEqual(result.failures,[],lang);
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
} finally {
  await browser.close();
  server.close();
}
