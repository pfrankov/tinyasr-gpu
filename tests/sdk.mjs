// Serve *only* the distribution for third-party apps. No TinyASR UI,
// stylesheet, separate WASM resource, worker file or embedded demo is present.
import { chromium, webkit, firefox } from 'playwright';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { spec, stubModel } from './pinned.mjs';
import {rankModelFor} from '../web/rank-models.js';

const { server,url } = await serve(0,{sdk:true});
const kind = ({chromium,webkit,firefox})[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(kind===chromium ? { channel:process.env.CHROME_CHANNEL,args:['--mute-audio'] } : {});
try {
  const page=await browser.newPage();
  const model=spec('ru');
  const traffic=[], faults=[];
  page.on('pageerror', e=>faults.push(e.message));
  page.on('request', r=>{
    if (r.method()!=='GET') faults.push(r.method());
    if (!r.url().startsWith('blob:')) traffic.push(r.url());
  });
  await stubModel(page,model);
  await page.goto(url);
  await page.waitForFunction(()=>document.querySelectorAll('#lang option').length===94);
  assert.equal(await page.evaluate(async()=>{
    const {Transcriber}=await import('./tinyasr.mjs');
    const asr = new Transcriber();
    try { return await asr.warmup(); } finally { asr.close(); }
  }),false);
  const cold=await page.evaluate(async()=>{
    const {Transcriber}=await import('./tinyasr.mjs');
    const asr=new Transcriber();
    const part={text:'test',start:0,end:1,words:[{from:0,to:4,start:0,end:1}]};
    try {return await asr.alternatives(new Blob(['unused']),part,0);}
    finally {asr.close();}
  });
  assert.deepEqual(cold,[]);
  assert.deepEqual(traffic,[url,url+'tinyasr.mjs']);
  await page.locator('body').drop({files:'tests/fixtures/ru.wav'});
  await page.locator('#status').filter({hasText:/Готово/}).waitFor({timeout:90000});
  const first=(await page.locator('#text').textContent()).trim();
  assert.match(first,/Стоит уделить полчаса и прогуляться по необычной деревне/);
  if(process.env.REQUIRE_WEBGPU==='1') assert.match(await page.locator('#status').textContent(),/WebGPU/);
  const offline=[url,url+'tinyasr.mjs',model.url,rankModelFor('ru').url].sort();
  assert.deepEqual(traffic.slice().sort(),offline);
  await page.evaluate(async()=>{
    const {prepareModel,modelState}=await import('./tinyasr.mjs');
    for (const beam of [4,5]) await prepareModel('ru',{beam});
    if (await modelState('uk')!=='missing') throw Error('A shared speech checkpoint is not the Ukrainian word list');
  });
  assert.deepEqual(traffic.slice().sort(),offline,'Improve reuses all first-pass weights');
  await page.evaluate(async()=>{await (await import('./tinyasr.mjs')).prepareModel('uk')});
  offline.push(rankModelFor('uk').url);
  assert.deepEqual(traffic.slice().sort(),offline.sort());
  await page.unroute(rankModelFor('ru').url);
  await page.unroute(rankModelFor('uk').url);
  await page.unroute(model.url);
  await page.context().setOffline(true);
  const prepared = await page.evaluate(async()=>{
    const {prepareModel}=await import('./tinyasr.mjs');
    const verified=[];
    const pack=await prepareModel('uk',{onProgress:e=>verified.push(e)});
    return [pack.name,verified];
  });
  assert.deepEqual(prepared,[model.name,[{type:'verifying',cached:true}]]);
  await page.evaluate(()=>{
    const raw=document.createElement('input');
    raw.id='sample';raw.type='file';document.body.append(raw);
  });
  await page.locator('#sample').setInputFiles('tests/fixtures/ru.wav');
  const quality=await page.evaluate(async()=>{
    const {Transcriber,suggestWords,selectRefinedSegments}=await import('./tinyasr.mjs');
    const file=document.getElementById('sample').files[0];
    const asr=new Transcriber();
    try {
      const invalid=await asr.transcribe(file,{beam:3}).then(()=>'',e=>e.name);
      const base=await asr.transcribe(file,{wordScores:true});
      const options={vocabulary:[{text:'тридцать минут',forms:['полчаса']}]};
      const learned=await asr.transcribe(file,options);
      const review=suggestWords(learned.segments,{language:'ru',...options});
      const changed=await asr.transcribe(file,{
        replacements:[{from:'деревне',to:'деревне Иваново'}],
        dictionary:['Название | полчаса'],wordScores:true
      });
      const fixed=await asr.transcribe(file,{beam:4,wordScores:true});
      const improved=await asr.transcribe(file,{beam:5,wordScores:true});
      const repeat=await asr.transcribe(file,{beam:4,wordScores:true});
      if (JSON.stringify(fixed.segments)!==JSON.stringify(repeat.segments)) throw Error('Stale search state');
      const selected=selectRefinedSegments(base.segments,improved.segments);
      if(selected.length!==base.segments.length || selected.some((s,i)=>s!==base.segments[i] && s!==improved.segments[i]))
        throw Error('Expected whole windows from the two passes');
      const missing=improved.segments.map(s=>({...s,text:'',words:[]}));
      if(selectRefinedSegments(base.segments,missing)[0]!==base.segments[0]) throw Error('Lost a spoken passage');
      const segment=improved.segments[0];
      const idx=segment.words.findIndex(w=>segment.text.slice(w.from,w.to)==='полчаса');
      const before=JSON.stringify(segment);
      const choices=await asr.alternatives(file,segment,idx);
      if (JSON.stringify(segment)!==before) throw Error('Choice lookup changed a segment');
      const cancelled=await asr.alternatives(file,segment,idx,{signal:AbortSignal.abort()}).then(()=>'',e=>e.name);
      const bad=await asr.alternatives(file,segment,-1).then(()=>'',e=>e.name);
      const controller=new AbortController();
      const active=asr.alternatives(file,segment,idx,{signal:controller.signal}).then(()=>'',e=>e.name);
      controller.abort();
      if (await active!=='AbortError') throw Error('Active review did not stop');
      const reopened=await asr.alternatives(file,segment,idx);
      if (JSON.stringify(choices)!==JSON.stringify(reopened)) throw Error('Changed choices after reopening cached model');
      const reset=await asr.transcribe(file);
      return {invalid,base,changed,fixed,improved,reset,learned,checks:review.checks.size,observed:review.learned,choices,cancelled,bad};
    } finally { asr.close(); }
  });
  assert.equal(quality.invalid,'RangeError');
  assert.equal(quality.base.text,first);
  assert.equal(quality.learned.text,first);
  assert.ok(quality.learned.segments[0].words.every(w=>Number.isFinite(w.margin)));
  assert.equal(quality.checks,0);
  assert.ok(quality.observed.includes('прогуляться'));
  assert.ok(Array.isArray(quality.choices) && quality.choices.length<=4);
  assert.equal(quality.choices.length,new Set(quality.choices).size);
  assert.equal(quality.cancelled,'AbortError');
  assert.equal(quality.bad,'RangeError');
  assert.match(quality.changed.text,/деревне Иваново/);
  assert.ok(quality.changed.segments[0].words.some(w=>w.suggestion?.text==='Название'));
  assert.match(quality.fixed.text,/прогуляться/);
  assert.match(quality.improved.text,/прогуляться/);
  for(const r of [quality.base,quality.fixed,quality.improved]){
    assert.ok(r.segments[0].words.every(w=>Number.isFinite(w.margin)&&w.margin>=0));
  }
  assert.equal(quality.reset.text,first);
  assert.ok(quality.reset.segments[0].words.every(w=>!('margin' in w)));
  // This forces at least two windows. The next asynchronous GPU encode
  // must not borrow the first encoder's getters during token decoding.
  const multi = await page.evaluate(async()=>{
    const {Transcriber}=await import('./tinyasr.mjs');
    const file=document.getElementById('sample').files[0];
    const pcm=new Uint8Array(await file.arrayBuffer());
    const header=pcm.slice(0,44);
    const view=new DataView(header.buffer);
    const size=(pcm.length-44)*4;
    view.setUint32(4,36+size,true);
    view.setUint32(40,size,true);
    const asr=new Transcriber();
    try {
      const warm = Promise.all([asr.warmup(), asr.warmup()]);
      const recording=new Blob([header,...Array(4).fill(pcm.subarray(44))],{type:'audio/wav'});
      const ticks = [];
      const result = await asr.transcribe(recording, {onProgress(event) {
        if (event.type==='loading' || event.type==='verifying') throw Error('Duplicate setup');
        if (event.type==='segment') ticks.push(event.computeMs);
      }});
      return {...result, ticks, warm:await warm};
    } finally { asr.close(); }
  });
  assert.equal(multi.duration,21.6);
  assert.deepEqual(multi.warm,[true,true]);
  assert.equal(multi.ticks.length,multi.segments.length);
  assert.ok(multi.ticks.every((ms,i)=>ms>0 && (!i || ms>=multi.ticks[i-1])));
  assert.equal(multi.ticks.at(-1),multi.computeMs);
  assert.ok(multi.computeMs<=multi.elapsedMs+1 && multi.elapsedMs<=multi.totalMs+1);
  assert.ok(multi.segments.length>=2);
  assert.equal(multi.segments.at(-1).end,multi.duration);
  if(process.env.REQUIRE_WEBGPU==='1') assert.equal(multi.backend,'WebGPU');
  const data=await page.evaluate(async()=>{
    const {Transcriber,languages,modelFor,modelState}=await import('./tinyasr.mjs');
    const file=document.getElementById('sample').files[0];
    const asr=new Transcriber({language:'ru',backend:'cpu'});
    const warming = asr.warmup();
    asr.close();
    if (await warming.then(()=>'',e=>e.name) !== 'AbortError') throw Error('Warmup survived close');
    if (!await asr.warmup()) throw Error('Warmup did not reuse a saved model');
    const steps=[];
    const r=await asr.transcribe(file,{onProgress:e=>steps.push(e.type)});
    const preview=[];
    const next=await asr.transcribe(file,{
      onWaveform({start,end,levels}) {
        preview.push(['wave',start,end,levels.length]);
      },
      onProgress(e) {
        if(e.type==='segment') preview.push(['segment',e.start,e.end,e.levels.length]);
      }
    });
    const controller=new AbortController();
    const pending=asr.transcribe(file,{signal:controller.signal});
    controller.abort();
    const abort=await pending.then(()=>'',e=>e.name);
    const restart=await asr.transcribe(file);
    asr.close();
    return {r,steps,preview,repeat:next.text,abort,restart:restart.text,
      n:languages.length,same:modelFor('ru').name===modelFor('uk').name,uk:await modelState('uk')};
  });
  assert.equal(data.n,94);
  assert.equal(data.same,true);
  assert.equal(data.uk,'saved');
  assert.equal(data.r.backend,'CPU');
  assert.deepEqual(data.steps,['ready','segment']);
  assert.equal(data.r.text,first);
  assert.equal(data.repeat,first);
  assert.deepEqual(data.preview,[['wave',0,5.4,54],['segment',0,5.4,54]]);
  assert.equal(data.abort,'AbortError');
  assert.equal(data.restart,first);
  assert.ok(data.steps.includes('segment')&&!data.steps.includes('download'));
  const s=data.r.segments[0];
  assert.deepEqual(s.words.map(w=>s.text.slice(w.from,w.to)),first.match(/\p{L}+/gu));
  assert.deepEqual(traffic.slice().sort(),offline);
  assert.deepEqual(faults,[]);
  console.log(browser.version(),'One-file module, example embed, lazy weights, offline CPU, word offsets and cancellation passed.');
} finally {
  await browser.close();
  server.close();
}
