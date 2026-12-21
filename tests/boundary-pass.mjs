// A genuine split word on the Russian hour. Keep the cut and its context
// without storing a second fixture or sending the reference to the worker.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { spec, stubModel } from './pinned.mjs';

const {server,url}=await serve(0);
const loss=process.argv.includes('--loss');
const sdk=process.argv.includes('--sdk');
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page=await browser.newPage();
  const requests=[],errors=[];
  page.on('request',req=>{if(req.url().startsWith('https:')) requests.push(req.url());});
  page.on('pageerror',e=>errors.push(e.message));
  await stubModel(page,spec('ru'));
  if(sdk) await page.route(url+'tinyasr.mjs',route=>route.fulfill({
    path:'target/sdk/tinyasr.mjs',contentType:'text/javascript'
  }));
  if(loss) await page.route(url+'worker.js',async route=>{
    const response=await route.fetch();
    // Invalidate the actual device on the first greedy submission after
    // the five-path pass. The retained features must survive that handoff.
    const prefix=`{
      let device,armed=false,search=false;
      const request=GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice=async function(...args){
        return device=await request.apply(this,args);
      };
      const post=self.postMessage.bind(self);
      self.postMessage=(event,...rest)=>{
        if(event.type==='segment' && event.refinementProgress) armed=true;
        post(event,...rest);
      };
      const pipeline=GPUComputePassEncoder.prototype.setPipeline;
      GPUComputePassEncoder.prototype.setPipeline=function(p){
        if(armed && p.label==='search') search=true;
        return pipeline.call(this,p);
      };
      const submit=GPUQueue.prototype.submit;
      GPUQueue.prototype.submit=function(...args){
        submit.apply(this,args);
        if(search && device){device.destroy();device=null;}
      };
    }`;
    await route.fulfill({response,body:prefix+await response.text()});
  });
  await page.route(url+'check',r=>r.fulfill({contentType:'text/html',body:'<!doctype html>'}));
  await page.goto(url+'check');
  const result=await page.evaluate(async ({backend,sdk})=>{
    const {default:init,AudioFile}=await import('./tinyasr.js');
    const {Transcriber}=await import(sdk?'./tinyasr.mjs':'./transcriber.js');
    const {playbackWave,playbackPart}=await import('./soundtrack.js');
    const {correctWords}=await import('./dictionary.js');
    await init();
    const audio=new Uint8Array(await (await fetch('./example.opus')).arrayBuffer());
    const source=await AudioFile.open({read:async(a,b)=>audio.subarray(a,b)},audio.length,'ru');
    const parts=[];
    // Keep exactly the same passage regardless of earlier silence choices.
    const start=94866*160,end=98928*160;
    let at=0;
    try {
      while(at<end) {
        const pcm=await source.next_pcm();
        if (at+pcm.length>start)
          parts.push(playbackPart(pcm.subarray(Math.max(0,start-at),end-at)));
        at+=pcm.length;
      }
    } finally {source.free();}
    const file=playbackWave(parts);
    const asr=new Transcriber({language:'ru',backend});
    try {
      const first=await asr.transcribe(file,{wordScores:true});
      const previousSegments=first.segments;
      const speakerTurns=[{start:0,end:11.1,speaker:1},{start:11.3,end:30,speaker:2}];
      await asr.transcribe(file,{beam:5,speakerTurns}).then(
        ()=>{ throw Error('Accepted unpaired speaker times'); },
        error=>{ if (!error.message.includes('previousSegments')) throw error; }
      );
      const snapshot=segments=>JSON.stringify(segments.map(({start,end,text,words})=>({start,end,text,words})));
      const before=snapshot(previousSegments);
      const progress=[],waves=[];
      const improved=await asr.transcribe(file,{beam:5,previousSegments,speakerTurns,onWaveform(e){
        waves.push(structuredClone(e,{transfer:[e.levels.buffer]}));
      },onProgress(e){
        if(e.type==='segment') {
          const wave=waves.shift();
          if (wave?.start!==e.start || wave.end!==e.end || wave.levels.length!==e.levels.length ||
              wave.levels.some((v,i)=>v!==e.levels[i])) throw Error('Mismatched Improve waveform');
        }
        if(e.type==='segment'||e.type==='recheck') progress.push(e.refinementProgress);
      }});
      if(waves.length) throw Error('Unexpected trailing waveform');
      if(before!==snapshot(previousSegments)) throw Error('Mutated the original recording');
      const old=previousSegments[0];
      const corrected=correctWords(old,old.words.length-1,1,'Проверено',
        new Intl.Segmenter('ru',{granularity:'word'}));
      const edited=await asr.transcribe(file,{beam:5,previousSegments:[corrected,...previousSegments.slice(1)]});
      const again=await asr.transcribe(file,{wordScores:true});
      if(before!==snapshot(again.segments)) throw Error('Stale recheck state');
      return {first,improved,edited:edited.text,progress};
    } finally {asr.close();}
  },{backend:loss?'auto':process.env.CPU?'cpu':'webgpu',sdk});
  const {first,improved,edited,progress}=result;
  if(loss){
    assert.equal(first.backend,'WebGPU');
    assert.equal(improved.backend,'CPU');
    assert.ok(improved.fallback);
  }
  assert.match(improved.text,/смертельно, а расстанетесь/);
  assert.equal(first.segments[0].end,11.2);
  assert.match(first.segments[1].text,/^Тельно,/i);
  assert.match(edited,/Проверено/);
  assert.deepEqual(improved.segments.map(p=>[p.start,p.end]),first.segments.map(p=>[p.start,p.end]));
  assert.equal(improved.duration,first.duration);
  assert.ok(improved.computeMs>0 && improved.computeMs<=improved.totalMs+1);
  assert.ok(progress.length>first.segments.length);
  assert.ok(progress.every((x,i)=>x>0 && x<=1 && (!i||x>=progress[i-1])));
  assert.equal(progress.at(-1),1);
  assert.equal(requests.length,2,'only the speech checkpoint and its existing word table');
  assert.deepEqual(errors,[]);
  console.log(improved.backend,'preserved the clock, corrections and first-pass result',progress);
} finally {
  await browser.close();
  server.close();
}
