// Compare only the file feature extractors. Replay the same 16 kHz PCM
// windows through both WASM builds, without loading a model or a GPU.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';

const {BASELINE_DIR,CANDIDATE_DIR='dist',CHROME_CHANNEL}=process.env;
assert.ok(BASELINE_DIR,'Set BASELINE_DIR to the reference dist directory');
const {server,url}=await serve(0,{directory:CANDIDATE_DIR});
const browser=await chromium.launch({channel:CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page=await browser.newPage();
  await page.route(url+'control',r=>r.fulfill({body:'<!doctype html>',contentType:'text/html'}));
  for (const name of ['tinyasr_bg.wasm','tinyasr.js']) {
    await page.route(url+'before/'+name,r=>r.fulfill({path:resolve(BASELINE_DIR,name),
      contentType:name.endsWith('.js')?'text/javascript':'application/wasm'}));
  }
  await page.goto(url+'control');
  await page.evaluate(async()=>{
    const before=await import('./before/tinyasr.js'),after=await import('./tinyasr.js');
    await before.default();
    await after.default();
    const file=new Uint8Array(await (await fetch('./example.opus')).arrayBuffer());
    const track=await after.AudioFile.open({read:async(a,b)=>file.subarray(a,b)},file.length,'ru');
    const windows=[];
    try {
      for (let x;(x=await track.next_pcm());) windows.push(x);
    } finally {track.free()}
    const duration=windows.reduce((n,x)=>n+x.length,0)/16000;
    if (duration!==3600) throw Error('Incomplete demo audio');
    const input={before:before.FeatureExtractor.create(false,4),after:after.FeatureExtractor.create(false,4)};
    window.quiet=()=>{
      for (const x of windows) for (let j=0;j<x.length;j++) x[j]/=32;
    };
    window.verify=()=>{
      let changed=0;
      const different=(a,b)=>a.length!==b.length || a.some((v,i)=>v!==b[i]);
      for (const x of windows) {
        const a=input.before.extract(x),b=input.after.extract(x);
        if (a.samples!==b.samples || different(a.take_levels(),b.take_levels())) throw Error('Changed waveform');
        if (different(a.into_frames(),b.into_frames())) changed++;
      }
      return {changed,count:windows.length,duration};
    };
    window.pass=build=>{
      const bank=input[build], start=performance.now();
      for (const x of windows) bank.extract(x).free();
      return performance.now()-start;
    };
  });
  for (const mode of ['normal','quiet']) {
    if (mode==='quiet') await page.evaluate(()=>quiet());
    const check=await page.evaluate(()=>verify());
    for (let pair=0;pair<=8;pair++) {
      for (const build of pair%2?['before','after']:['after','before']) {
        const ms=await page.evaluate(label=>pass(label),build);
        console.log(JSON.stringify({mode,pair,warmup:!pair,build,ms,...check}));
      }
    }
  }
} finally {await browser.close();server.close()}
