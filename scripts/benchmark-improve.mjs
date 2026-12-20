// Time the first Improve click and a repeat after Undo in a fresh browser.
// Local pinned weights keep unrelated network variation out of the run.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';
import {spec,stubAppModels,stubSearch,waitForResult} from '../tests/pinned.mjs';

const [language='ru',count='3']=process.argv.slice(2);
if (!['en','ru'].includes(language) || !/^[1-7]$/.test(count)) {
  throw Error('Usage: node scripts/benchmark-improve.mjs ru|en [1..7]');
}
const {BASELINE_DIR,CANDIDATE_DIR='dist'}=process.env;
const versions=BASELINE_DIR?['before','after']:['after'];
const digests=new Map();

async function measure(version,pair) {
  const directory=version==='before'?BASELINE_DIR:CANDIDATE_DIR;
  const {server,url}=await serve(0,{directory});
  const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
  try {
    const page=await browser.newPage({locale:language==='ru'?'ru-RU':'en-US',reducedMotion:'reduce'});
    const errors=[];
    page.setDefaultTimeout(180000);
    page.on('pageerror',e=>errors.push(e.message));
    await stubAppModels(page,spec(language));
    await stubSearch(page,language);
    await page.goto(url);
    await page.evaluate(async()=>{
      const {Transcriber}=await import('./transcriber.js');
      const run=Transcriber.prototype.transcribe;
      window.calls=[];
      Transcriber.prototype.transcribe=async function(file,options) {
        const result=await run.call(this,file,options);
        const {duration,backend,computeMs,totalMs,segments}=result;
        calls.push({beam:options.beam??1,duration,backend,computeMs,totalMs,segments});
        return result;
      };
    });
    await page.locator('#example').click();
    await waitForResult(page);
    await page.locator('#improve').waitFor();
    for (const repeat of [false,true]) {
      const {first,improved,actionMs}=await page.evaluate(async repeat=>{
        const button=document.getElementById('improve');
        if (repeat) button.click();
        if (button.dataset.mode!=='improve') throw Error('Cannot start the second pass');
        const notice=document.getElementById('notice');
        const actionMs=await new Promise((resolve,reject)=>{
          const timeout=setTimeout(()=>reject(Error('Improve did not finish')),180000);
          const observer=new MutationObserver(()=>{
            if (notice.hidden && button.dataset.mode!=='undo') return;
            observer.disconnect();
            clearTimeout(timeout);
            if (!notice.hidden) return reject(Error(notice.textContent));
            requestAnimationFrame(()=>resolve(performance.now()-start));
          });
          observer.observe(button,{attributes:true,attributeFilter:['data-mode']});
          observer.observe(notice,{attributes:true,attributeFilter:['hidden']});
          const start=performance.now();
          button.click();
        });
        if (calls.length!==(repeat?3:2) || calls[0].beam!==1 || calls.at(-1).beam!==calls[1].beam)
          throw Error('Missing recognition pass');
        return {actionMs,first:calls[0],improved:calls.at(-1)};
      },repeat);
      if (version==='after') assert.equal(improved.beam,5);
      else assert.ok([4,5].includes(improved.beam),'Expected a refinement pass in the comparison build');
      for (const m of [first,improved]) {
        assert.equal(m.backend,'WebGPU');
        assert.ok(Math.abs(m.duration-3600)<.02 && m.computeMs>0 && m.totalMs>=m.computeMs-1);
        m.sha256=createHash('sha256').update(JSON.stringify(m.segments)).digest('hex');
        m.segments=m.segments.length;
        const key=m===first?'original':version;
        if (digests.has(key)) assert.equal(digests.get(key),m.sha256,key+' results changed');
        digests.set(key,m.sha256);
      }
      assert.ok(first.segments>0 && first.segments===improved.segments);
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({version,pair,language,chrome:browser.version(),repeat,actionMs,first,improved}));
    }
  } finally {await browser.close();server.close()}
}
for (let pair=1;pair<=Number(count);pair++) {
  for (const version of pair%2?versions:[...versions].reverse()) await measure(version,pair);
}
