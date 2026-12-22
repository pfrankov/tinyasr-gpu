// Exercise cold, cancelled, offline and corrupted ranking data without a microphone.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {serve} from '../scripts/serve.mjs';
import {rankModelFor} from '../web/rank-models.js';
import {spec,fixture,archive,reply} from './pinned.mjs';

const {server,url}=await serve(0,{sdk:true});
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page=await browser.newPage();
  const speech=spec('ru'),rank=rankModelFor('ru');
  const [voice,table]=await Promise.all([archive(speech),fixture(rank)]);
  const requests=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if (!r.url().startsWith('https:')) return;
    requests.push(r.url());
    if (r.method()!=='GET' || r.postData() || r.headers().referer || r.headers().cookie) errors.push(r.url());
  });
  const gate=Promise.withResolvers();
  await page.route(speech.url,r=>reply(r,voice));
  await page.route(rank.url,async r=>{
    await gate.promise;
    await reply(r,table).catch(e=>{if (!r.request().failure()) throw e;});
  });
  await page.goto(url);
  const input=await page.evaluateHandle(async()=>{
    const {Transcriber}=await import('./tinyasr.mjs');
    window.asr=new Transcriber({backend:'cpu',cpuWorkers:1,language:'ru'});
    const input=document.createElement('input');
    input.type='file';
    window.run=async(options={})=>{
      const {text,segments}=await asr.transcribe(input.files[0],options);
      return {text,hasMargins:segments.some(s=>s.words.some(w=>w.margin!==undefined))};
    };
    return input;
  });
  await input.setInputFiles({name:'invalid.wav',mimeType:'audio/wav',buffer:Buffer.from('bad wave')});
  assert.equal(await page.evaluate(()=>run({signal:AbortSignal.timeout(4000)}).then(()=>false,()=>true)),true);
  assert.deepEqual(requests,[],'invalid audio must not request either checkpoint');
  await input.setInputFiles('tests/fixtures/ru.wav');
  // A clean measurement must never need a table or inherit caller hints.
  for (const options of [{acousticOnly:'true'},{acousticOnly:true,dictionary:['Пример']},
    {acousticOnly:true,vocabulary:[{text:'Минуты',forms:['минуты']}]},
    {acousticOnly:true,replacements:[{from:'полчаса',to:'тридцать минут'}]}]) {
    await assert.rejects(page.evaluate(o=>run(o),options),/acousticOnly/);
  }
  assert.deepEqual(requests,[]);
  const pending=[speech,rank].map(m=>page.waitForRequest(m.url,{timeout:8000}));
  await page.evaluate(()=>{
    window.abort=new AbortController();
    window.transfers=[];
    window.attempt=run({signal:abort.signal,onProgress:e=>{
      if (e.type==='download') transfers.push(e.total);
    }}).then(()=>'done',e=>e.name);
  });
  await Promise.all(pending);
  await page.waitForFunction(bytes=>transfers.at(-1)===bytes,rank.size,{timeout:15000});
  assert.equal(await page.evaluate(()=>{abort.abort();return attempt}),'AbortError');
  gate.resolve();
  await page.unroute(rank.url);
  const damaged=Buffer.from(table);
  damaged[damaged.length-1]^=1;
  await page.route(rank.url,r=>reply(r,damaged),{times:2});
  // An explicit offline save must still report a broken checksum. Automatic
  // recognition can continue with local context and never cache bad bytes.
  await assert.rejects(page.evaluate(async()=> (await import('./tinyasr.mjs')).prepareModel('ru')),/SHA-256/);
  const withoutTable=await page.evaluate(()=>run());
  assert.match(withoutTable.text,/полчаса/);
  assert.equal(await page.evaluate(async()=> (await import('./tinyasr.mjs')).modelState('ru')),'missing');
  await page.route(rank.url,r=>r.abort('internetdisconnected'),{times:1});
  assert.match((await page.evaluate(()=>run({beam:5}))).text,/полчаса/);
  // A warm speech model must not sit behind an indefinitely stalled list.
  const stalled=Promise.withResolvers();
  await page.route(rank.url,async r=>{
    await stalled.promise;
    await r.abort().catch(()=>{});
  },{times:1});
  try {
    const local=await page.evaluate(()=>run({signal:AbortSignal.timeout(8000)}));
    assert.equal(local.text,withoutTable.text);
  } finally { stalled.resolve(); }
  await page.route(rank.url,r=>reply(r,table));
  const saved=await page.evaluate(()=>run());
  assert.match(saved.text,/полчаса/);
  assert.equal(saved.hasMargins,false);
  assert.equal(requests.filter(x=>x===rank.url).length,6);
  assert.ok(requests.every(x=>x===rank.url || x===speech.url));
  // A browser with the shared checkpoint and an earlier vocabulary only
  // needs the selected replacement table. Its old entry must be retired.
  const earlier=requests.length;
  const upgraded=await page.evaluate(async rank=>{
    asr.close();
    const {modelState,prepareModel}=await import('./tinyasr.mjs');
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('tinyasr-models');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    try {
      const stale='previous-table';
      await new Promise((resolve,reject)=>{
        const tx=db.transaction(['weights','usage'],'readwrite');
        tx.objectStore('weights').delete(rank.sha256);
        tx.objectStore('weights').put(new Uint8Array(8),stale);
        tx.objectStore('usage').put([stale],rank.name);
        tx.oncomplete=resolve;
        tx.onabort=()=>reject(tx.error);
      });
      const before=await modelState('ru');
      const incomplete=await asr.warmup();
      if (!await asr.warmup({acousticOnly:true})) throw Error('Missing cached acoustic model');
      // Speech is cached, but the ranking table is missing. All widths
      // still work without it, even after a ranked recognition on this page.
      for (const beam of [1,4,5]) {
        const {text}=await run({acousticOnly:true,beam});
        if (!text.includes('полчаса')) throw Error('Missing speech in acoustic pass');
      }
      if (await modelState('ru')!=='missing') throw Error('Acoustic pass loaded a word table');
      if (await asr.warmup()) throw Error('Speech-only warmup incorrectly reported ranking ready');
      await prepareModel('ru');
      const old=await new Promise((resolve,reject)=>{
        const request=db.transaction('weights').objectStore('weights').count(stale);
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
      });
      return [before,incomplete,await modelState('ru'),await asr.warmup(),old];
    } finally { db.close(); }
  },rank);
  assert.deepEqual(upgraded,['missing',false,'saved',true,0]);
  assert.deepEqual(requests.slice(earlier),[rank.url]);
  const count=requests.length;
  await page.unrouteAll({behavior:'wait'});
  await page.context().setOffline(true);
  assert.deepEqual(await page.evaluate(()=>{asr.close();return run({wordScores:true})}),
    {...saved,hasMargins:true});
  for (const width of [4,5]) {
    const improved=await page.evaluate(beam=>run({beam,wordScores:true}),width);
    assert.ok(improved.hasMargins && improved.text.includes('полчаса'));
  }
  assert.equal(requests.length,count);
  await page.evaluate(()=>asr.close());
  assert.deepEqual(errors,[]);
  console.log(browser.version(),'cold parallel ranking, invalid input, cancellation, integrity, offline restart and scores passed');
} finally {await browser.close();server.close()}
