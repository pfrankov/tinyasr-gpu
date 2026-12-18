// The long-file CPU optimization belongs to the one-file SDK, not the UI.
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { spec, stubModel } from './pinned.mjs';

const { server, url } = await serve(0,{sdk:true});
const kind = ({chromium,webkit,firefox})[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(kind===chromium ? {channel:process.env.CHROME_CHANNEL,args:['--mute-audio']} : {});
try {
  const page = await browser.newPage();
  const failures = [];
  const model = spec('ru');
  let downloads = 0;
  page.on('pageerror',e=>failures.push(e.message));
  page.on('request',r=>{if(r.url()===model.url) downloads++;});
  await stubModel(page,model);
  await page.goto(url);
  const picker = await page.evaluateHandle(() => {
    const input = document.createElement('input');
    input.type='file';
    document.body.append(input);
    return input;
  });
  await picker.setInputFiles('tests/fixtures/ru.wav');
  const stats = await page.evaluate(async ({input, large}) => {
    const {Transcriber}=await import('./tinyasr.mjs');
    const brief=input.files[0];
    const wav=new Uint8Array(await brief.arrayBuffer());
    function repeat(count) {
      const header=wav.slice(0,44);
      const n=count*(wav.length-44);
      const data=new DataView(header.buffer);
      data.setUint32(4,n+36,true);
      data.setUint32(40,n,true);
      return new Blob([header,...Array(count).fill(wav.subarray(44))],{type:'audio/wav'});
    }
    const recording=repeat(12);
    const recognize=(cpuWorkers)=>new Transcriber({backend:'cpu',cpuWorkers});
    const single=recognize(1);
    const ref=await single.transcribe(recording);
    const custom={wordScores:true,dictionary:['GitHub | гит хаб'],
      replacements:[{from:'полчаса',to:'тридцать минут'}],beam:4};
    const edited=await single.transcribe(recording,custom);
    const full=large && await single.transcribe(repeat(21));
    single.close();
    const dual=recognize(2);
    const short=await dual.transcribe(brief);
    const events=[];
    const r=await dual.transcribe(recording,{onProgress:e=>{
      if(e.type==='segment')events.push({start:e.start,computeMs:e.computeMs});
    }});
    const improved=await dual.transcribe(recording,custom);
    const next=await dual.transcribe(recording);
    const controller=new AbortController();
    const abort=await dual.transcribe(recording,{signal:controller.signal,onProgress:e=>{
      if(e.type==='segment')controller.abort();
    }}).then(()=>'',e=>e.name);
    const restart=await dual.transcribe(brief);
    dual.close();
    const poolRuns=[];
    // Separate opt-in for machines with enough memory for six WASM heaps.
    if (large) {
      const pool=recognize(6);
      for (const file of [recording,repeat(21),recording,brief]) {
        const counts=[];
        const result=await pool.transcribe(file,{onProgress:e=>{
          if(e.type==='ready'||e.type==='segment') counts.push(e.cpuWorkers);
        }});
        poolRuns.push({result,counts});
      }
      pool.close();
    }
    return {ref,r,edited,improved,events,next,abort,short,restart,poolRuns,full};
  },{input:picker,large:process.env.TINYASR_TEST_LARGE==='1'});
  assert.equal(stats.ref.cpuWorkers,1);
  assert.equal(stats.short.cpuWorkers,1);
  assert.equal(stats.r.cpuWorkers,2);
  assert.equal(stats.next.cpuWorkers,2);
  assert.equal(stats.r.duration,64.8);
  assert.equal(stats.abort,'AbortError');
  assert.equal(stats.restart.text,stats.short.text);
  assert.deepEqual(stats.r.segments,stats.ref.segments);
  assert.deepEqual(stats.improved.segments,stats.edited.segments);
  assert.match(stats.improved.text,/тридцать минут/);
  assert.ok(stats.improved.segments.every(p => p.words.some(w => Number.isFinite(w.margin))));
  assert.deepEqual(stats.r.segments,stats.next.segments);
  assert.deepEqual(stats.events.map(e=>e.start),stats.ref.segments.map(s=>s.start));
  assert.equal(stats.events.at(-1).computeMs, stats.r.computeMs);
  assert.ok(stats.events.every((e,i)=>e.computeMs>0 && (!i || e.computeMs>=stats.events[i-1].computeMs)));
  for (const r of [stats.ref,stats.r,stats.next,stats.short,stats.restart,...stats.poolRuns.map(run=>run.result)]) {
    assert.ok(r.computeMs>0 && r.computeMs<=r.elapsedMs+1 && r.elapsedMs<=r.totalMs+1);
  }
  if (process.env.TINYASR_TEST_LARGE==='1') {
    assert.deepEqual(stats.poolRuns.map(run=>run.result.cpuWorkers),[4,6,4,1]);
    for (const [i,{result,counts}] of stats.poolRuns.entries()) {
      assert.deepEqual(result.segments,[stats.ref,stats.full,stats.ref,stats.short][i].segments);
      assert.equal(counts.length,result.segments.length+1);
      assert.ok(counts.every(n=>n===result.cpuWorkers));
    }
    console.log('Growing and reusing the CPU pool at 4, 6, 4 and 1 active workers passed.');
  }
  assert.equal(downloads,1);
  assert.deepEqual(failures,[]);
  console.log(browser.version(),'Ordered CPU results including words match, one download, one/two workers, reuse and active abort passed.');
} finally {
  await browser.close();
  server.close();
}
