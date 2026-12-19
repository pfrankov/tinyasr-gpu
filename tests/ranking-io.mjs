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
      const {text,segments}=await asr.transcribe(input.files[0],{beam:4,...options});
      return {text,hasMargins:segments.some(s=>s.words.some(w=>w.margin!==undefined))};
    };
    return input;
  });
  await input.setInputFiles({name:'invalid.wav',mimeType:'audio/wav',buffer:Buffer.from('bad wave')});
  assert.equal(await page.evaluate(()=>run({signal:AbortSignal.timeout(4000)}).then(()=>false,()=>true)),true);
  assert.deepEqual(requests,[],'invalid audio must not request either checkpoint');
  await input.setInputFiles('tests/fixtures/ru.wav');
  const pending=[speech,rank].map(m=>page.waitForRequest(m.url,{timeout:8000}));
  await page.evaluate(()=>{
    window.abort=new AbortController();
    window.attempt=run({signal:abort.signal}).then(()=>'done',e=>e.name);
  });
  await Promise.all(pending);
  assert.equal(await page.evaluate(()=>{abort.abort();return attempt}),'AbortError');
  gate.resolve();
  await page.unroute(rank.url);
  const damaged=Buffer.from(table);
  damaged[damaged.length-1]^=1;
  await page.route(rank.url,r=>reply(r,damaged),{times:1});
  assert.match(await page.evaluate(()=>run().catch(e=>e.message)),/SHA-256/);
  await page.route(rank.url,r=>reply(r,table));
  const saved=await page.evaluate(()=>run());
  assert.match(saved.text,/полчаса/);
  assert.equal(saved.hasMargins,false);
  assert.equal(requests.filter(x=>x===rank.url).length,3);
  assert.ok(requests.every(x=>x===rank.url || x===speech.url));
  const count=requests.length;
  await page.unrouteAll({behavior:'wait'});
  await page.context().setOffline(true);
  assert.deepEqual(await page.evaluate(()=>{asr.close();return run({wordScores:true})}),
    {...saved,hasMargins:true});
  assert.equal(requests.length,count);
  await page.evaluate(()=>asr.close());
  assert.deepEqual(errors,[]);
  console.log(browser.version(),'cold parallel ranking, invalid input, cancellation, integrity, offline restart and scores passed');
} finally {await browser.close();server.close()}
