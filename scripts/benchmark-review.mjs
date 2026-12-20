// Upload the same two test files from a fresh profile and then with learned
// spellings. The measurement wrapper is served only inside this browser.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';
import {spec,stubAppModels,stubSearch,waitForResult} from '../tests/pinned.mjs';

const repeats=Number(process.argv[2]??3);
if (!Number.isInteger(repeats) || repeats<1 || repeats>7) throw Error('Expected 1–7 measured passes');
const sites=[];
let browser;
const measure=`
  import {initQuality as create} from './quality.js?original';
  export * from './quality.js?original';
  export function initQuality(options) {
    const quality=create(options);
    const ready=quality.ready;
    quality.ready=function(...args) {
      const start=performance.now();
      const result=ready.apply(this,args);
      const end=performance.now();
      window.reviewTiming={model:args[2].computeMs,check:end-start,text:end-window.sampleStart};
      return result;
    };
    return quality;
  }`;

async function open(site,language) {
  const page=await browser.newPage({locale:language==='ru'?'ru-RU':'en-US'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await stubAppModels(page,spec(language));
  await stubSearch(page,language);
  await page.route(site.url+'quality.js',r=>r.fulfill({contentType:'text/javascript',body:measure}));
  await page.goto(site.url);
  await page.locator('#audio').evaluate(input=>input.addEventListener('change',()=>{
    window.reviewTiming=null;
    window.sampleStart=performance.now();
  },{capture:true}));
  return {page,errors,name:site.name};
}

async function run({page,errors,name},language,i) {
  await page.locator('#audio').setInputFiles(language==='ru'?'tests/fixtures/white-nights-ru.opus':'web/example-en.opus');
  await waitForResult(page,{timeout:180000});
  const data=await page.evaluate(language=>{
    const get=id=>document.getElementById(id);
    const ready=performance.now()-window.sampleStart;
    if (!get('notice').hidden) throw Error(get('notice').textContent);
    return {...window.reviewTiming,ready,backend:get('engine').innerText,
      review:Number(get('reviewCount').textContent),marked:get('text').querySelectorAll('.uncertain').length,
      learned:JSON.parse(localStorage.getItem('tinyasr.observed.'+language)).entries.length,
      rows:Array.from(get('text').children,p=>[p.querySelector('time').dateTime,
        p.querySelector('bdi').textContent,p.querySelector('.speaker-name')?.dataset.speaker])};
  },language);
  assert.deepEqual(errors,[]);
  assert.equal(data.backend,'WebGPU');
  assert.equal(data.review,data.marked);
  assert.equal(data.rows.length,language==='ru'?279:274);
  assert.ok(data.model>0 && data.check>0 && data.check<data.text && data.text<=data.ready);
  const digest=createHash('sha256').update(JSON.stringify(data.rows)).digest('hex');
  console.log([browser.version(),language,name,i,Number(i===0),
    ...[data.model,data.check,data.text,data.ready].map(t=>t.toFixed(1)),
    data.review,data.learned,digest].join(','));
  await page.locator('#home').click();
  await page.locator('#browse').waitFor();
  return digest;
}

try {
  for (const [name,directory] of [['baseline',process.env.BASELINE_DIR],['candidate',process.env.CANDIDATE_DIR||'dist']]) {
    if (directory) sites.push({name,...await serve(0,{directory,prefix:'/tinyasr-gpu/'})});
  }
  browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
  console.log('browser,language,site,run,warmup,model_ms,word_review_ms,text_ready_ms,app_ready_ms,review,learned,transcript_sha256');
  for (const language of ['en','ru']) {
    const pages=[];
    for (const site of sites) pages.push(await open(site,language));
    let reference;
    for (let i=0;i<=repeats;i++) {
      for (const entry of i%2?pages.slice().reverse():pages) {
        const digest=await run(entry,language,i);
        reference??=digest;
        assert.equal(digest,reference,'Text, timestamps or speakers changed');
      }
    }
    for (const {page} of pages) await page.close();
  }
} finally {
  await browser?.close();
  for (const {server} of sites) server.close();
}
