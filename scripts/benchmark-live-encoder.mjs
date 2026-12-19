// Replay identical prefixes on WebGPU. This separates the cost of each
// projection from the number of drafts a faster device can schedule.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {spec} from '../tests/pinned.mjs';
import {traceDevice} from './live-load.mjs';
import {serve} from './serve.mjs';

const {BASELINE_DIR,CANDIDATE_DIR='dist',TINYASR_MODELS_DIR='.cache',CHROME_CHANNEL}=process.env;
const [language='ru',count='10']=process.argv.slice(2);
if (!BASELINE_DIR || !/^(?:[1-9]|1[0-9]|20)$/.test(count))
  throw Error('Set BASELINE_DIR and run node scripts/benchmark-live-encoder.mjs [language] [pairs 1..20]');
const lengths=[2560,8192,14336,24576,32000,51200,67584,86016,102400,126976,153600,
  167936,194560,217088,241664,256000];
const pack=spec(language),sites=[];
const browser=await chromium.launch({channel:CHROME_CHANNEL,args:['--mute-audio']});
try {
  let reference;
  for (const [version,directory] of [['before',BASELINE_DIR],['after',CANDIDATE_DIR]]) {
    const site=await serve(0,{directory});
    sites.push(site);
    const page=site.page=await browser.newPage();
    site.version=version;
    await page.route(site.url+'check',r=>r.fulfill({contentType:'text/html',body:'<input type=file multiple>'}));
    await page.goto(site.url+'check');
    await page.locator('input').setInputFiles([resolve(TINYASR_MODELS_DIR,pack.name+'.gz'),'tests/fixtures/ru.wav']);
    await page.evaluate(traceDevice);
    const proof=await page.evaluate(async ({lengths,pack,language})=>{
      const {default:init,FeatureExtractor,TinyASR}=await import('./tinyasr.js');
      const {unpack}=await import('./weights.js');
      await init();
      const [model,file]=document.querySelector('input').files;
      const bytes=await unpack(pack,new Uint8Array(await model.arrayBuffer()));
      const engine=await TinyASR.load(bytes,language,'webgpu');
      const source=new Int16Array(await file.arrayBuffer(),44);
      const audio=Float32Array.from({length:lengths.at(-1)},(_,i)=>source[(17600+i)%source.length]/32768);
      window.run=async proof=>{
        const bank=FeatureExtractor.create(true);
        engine.set_live(true);
        const hashes=[];
        try {
          for (const end of lengths) {
            const encoded=await engine.encode(bank.extract(audio.subarray(0,end)));
            const projection=encoded.into_projection();
            if (proof) {
              const digest=await crypto.subtle.digest('SHA-256',projection.buffer);
              hashes.push(Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join(''));
            }
          }
          return hashes;
        } finally { bank.free();engine.set_live(false); }
      };
      const hashes=await run(true);
      const start=performance.timeOrigin+performance.now();
      window.read=()=>new Promise((resolve,reject)=>{
        const channel=new BroadcastChannel('live-load');
        const timer=setTimeout(()=>reject(Error('Missing encoder timestamps')),5000);
        channel.onmessage=({data})=>{
          clearTimeout(timer);
          channel.close();
          if (data.error) reject(Error(data.error));
          else resolve(data);
        };
        channel.postMessage({start,timeline:true});
      });
      return hashes;
    },{lengths,pack,language});
    reference??=proof;
    assert.deepEqual(proof,reference,'A WebGPU projection changed');
  }
  for (let pair=1;pair<=Number(count);pair++)
    for (const site of pair%2?sites:[...sites].reverse()) await site.page.evaluate(()=>run(false));
  for (const {page,version} of sites) {
    const {groups,durations}=await page.evaluate(()=>read());
    assert.equal(durations.length,Number(count)*lengths.length);
    const gpuMs=[];
    for (let i=0;i<durations.length;i+=lengths.length)
      gpuMs.push(durations.slice(i,i+lengths.length).reduce((a,b)=>a+b,0));
    console.log(JSON.stringify({browser:browser.version(),version,language,lengths,
      projections:reference,groupsPerTake:groups/Number(count),gpuMs}));
  }
} finally {
  await browser.close();
  for (const {server} of sites) server.close();
}
