// Compare file gestures against another built site with the same real model
// files and a single shared network budget. No speech or search calls are mocked.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { serve } from './serve.mjs';
import { archive, fixture, spec, voiceWeights, waitForResult, enDemo, ruDemo } from '../tests/pinned.mjs';
import { voiceModels } from '../web/voice-models.js';
import { searchModelFor } from '../web/search-models.js';
import { rankModelFor } from '../web/rank-models.js';

const [code='ru', lead='3000', rate='100', repeats='2'] = process.argv.slice(2);
assert.ok(['en','ru'].includes(code), 'Expected ru or en');
const leadMs=Number(lead), mbps=Number(rate), pairs=Number(repeats);
assert.ok(Number.isInteger(leadMs) && leadMs >= 0 && leadMs <= 30000);
assert.ok(Number.isFinite(mbps) && mbps >= 10 && mbps <= 1000);
assert.ok(Number.isInteger(pairs) && pairs >= 1 && pairs <= 8);
const speech=spec(code), rank=rankModelFor(code), auxiliary=[...searchModelFor(code).files,rank];
const files=[speech, ...voiceModels, ...auxiliary];
const indicesOf=models=>models.map(model=>files.indexOf(model)).sort();
process.env.TINYASR_MODELS_DIR ||= '.cache';
const buffers=await Promise.all([archive(speech),...voiceModels.map(voiceWeights),...auxiliary.map(f=>fixture(f))]);
// Keep the manually verified search phrases tied to the same recordings.
const source=resolve(code==='ru'?'web/example.opus':'web/example-en.opus');
const {phrase,rows,time}=code==='ru'?ruDemo:enDemo;

// Each tick shares bytes among writable sockets. Stop writing when the browser
// stops reading. Otherwise the server itself buffers the full file and the
// test would ignore the effect of backpressure on concurrent transfers.
const active = new Set();
let timer, previous;
function tick() {
  const now=performance.now();
  let budget=Math.floor((now-previous)*mbps*125);
  previous=now;
  while (active.size) {
    const available=[...active].filter(x=>!x.res.writableNeedDrain);
    if (!available.length || budget<available.length) break;
    const share=Math.floor(budget/available.length);
    for (const item of available) {
      const {res, data, offset}=item;
      const chunk=data.subarray(offset,offset+share);
      item.offset+=chunk.length;
      budget-=chunk.length;
      if (item.offset===data.length) {
        active.delete(item);
        res.end(chunk);
      } else res.write(chunk);
    }
  }
  if (!active.size) {
    clearInterval(timer);
    timer=null;
  }
}

const host=createServer((req,res)=>{
  const data=buffers[req.url.slice(1)];
  if (req.method!=='GET'||!Buffer.isBuffer(data)) return res.writeHead(404).end();
  const item={data,res,offset:0};
  const start=setTimeout(()=>{
    res.writeHead(200,{'Content-Length':data.length,'Content-Type':'application/octet-stream',
      'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'});
    res.flushHeaders();
    if (!timer) {
      previous=performance.now();
      timer=setInterval(tick,5);
    }
    active.add(item);
  },50);
  res.once('close',()=>{clearTimeout(start);active.delete(item);});
});
await new Promise(done=>host.listen(0,'127.0.0.1',done));
const origin='http://127.0.0.1:'+host.address().port+'/';

function observe({urls,origin}) {
  const times=window.times={requests:[],beforeFile:[],beforeQuery:[]}, now=()=>performance.now();
  const get=id=>document.getElementById(id);
  const fetchResource=window.fetch;
  window.fetch=(source,options)=>{
    const i=urls.indexOf(String(source));
    if (i<0) return fetchResource(source,options);
    times.requests.push(i);
    if (!times.file) times.beforeFile.push(i);
    if (!times.query) times.beforeQuery.push(i);
    return fetchResource(origin+i,options);
  };
  for (const [type,id,field] of [['click','browse','start'],['change','audio','file'],
    ['dragenter','title','start'],['drop','title','file']]) {
    window.addEventListener(type,e=>{
      if (e.target.closest?.('#'+id)) times[field]??=now();
    },true);
  }
  document.addEventListener('DOMContentLoaded',()=>{
    new MutationObserver(()=>{
      if(get('text').childElementCount)times.first??=now();
    }).observe(get('text'),{childList:true});
    new MutationObserver(()=>{
      if(times.first&&!get('again').hidden)times.text??=now();
    }).observe(get('again'),{attributes:true,attributeFilter:['hidden']});
    new MutationObserver(()=>{
      if(times.first&&!get('result').classList.contains('processing'))times.ready??=now();
    }).observe(get('result'),{attributes:true,attributeFilter:['class']});
    get('query').addEventListener('input',()=>times.query=now(),true);
    const find=get('query').closest('.find');
    new MutationObserver(()=>{
      if(times.query&&find.ariaBusy==='false') {
        get('text').querySelector('p.found')?.getBoundingClientRect();
        times.found??=now();
      }
    }).observe(find,{attributes:true,attributeFilter:['aria-busy']});
  });
}

let digest;
async function measure(browser, site, pair) {
  const page=await browser.newPage({locale:code==='ru'?'ru-RU':'en-US',reducedMotion:'reduce'});
  const failures=[];
  page.on('pageerror',error=>failures.push(error.message));
  try {
    await page.addInitScript(observe,{urls:files.map(f=>f.url),origin});
    for (const cache of ['empty','saved']) {
      await page.goto(site.url);
      if (cache==='empty') await page.locator('#prepare').waitFor();
      else await page.getByText(code==='ru'?'Модели в кеше браузера':'Models saved in this browser',{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(()=>times.requests),[]);
      if (leadMs) {
        const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.locator('#browse').click()]);
        await page.waitForTimeout(leadMs);
        await picker.setFiles(source);
      } else await page.locator('#title').drop({files:source});
      await waitForResult(page,{timeout:180000});
      const result=await page.evaluate(()=>{
        const el=id=>document.getElementById(id);
        if (!el('notice').hidden) throw Error(el('notice').textContent);
        return {backend:el('engine').textContent,rows:Array.from(el('text').children,p=>
          [p.querySelector('time').dateTime,p.querySelector('bdi').textContent,p.querySelector('.speaker-name')?.dataset.speaker])};
      });
      assert.equal(result.backend,'WebGPU');
      assert.equal(result.rows.length,rows);
      const hash=createHash('sha256').update(JSON.stringify(result.rows)).digest('hex');
      digest??=hash;
      assert.equal(hash,digest,'Transcript, time or speaker labels changed');
      const query=page.locator('#query');
      const literalMs=await query.evaluate((field,value)=>{
        field.focus();
        field.value=value;
        field.dispatchEvent(new InputEvent('input',{inputType:'insertFromPaste',data:value}));
        const mark=document.querySelector('#text p.found mark');
        if (!mark?.getBoundingClientRect().width) throw Error('Literal match must be available synchronously');
        return performance.now()-times.query;
      },code==='ru'?'рыбак':'lonely');
      await page.waitForFunction(()=>times.found);
      const t=await page.evaluate(()=>times);
      await query.fill(phrase);
      await page.locator('.find[aria-busy=false]').waitFor();
      const hit=await page.locator('#text p.found time').textContent();
      assert.equal(hit,time);
      assert.deepEqual(t.requests.sort(),cache==='empty'?files.map((_,i)=>i):[]);
      if (site.name==='candidate' && cache==='empty') {
        assert.deepEqual(t.beforeQuery.sort(),indicesOf([speech,rank,...voiceModels]));
        assert.deepEqual(t.beforeFile.sort(),indicesOf([speech,rank]));
      }
      const bytes=indices=>indices.reduce((n,i)=>n+buffers[i].length,0);
      assert.deepEqual(failures,[]);
      assert.ok(t.start<=t.file && t.file<t.first && t.first<=t.text && t.text<=t.ready);
      const ms=x=>Math.round(x*10)/10;
      console.log(JSON.stringify({platform:process.platform,browser:browser.version(),code,
        site:site.name,pair,mbps,leadMs,cache,selectionMs:ms(t.file-t.start),
        firstMs:ms(t.first-t.file),textMs:ms(t.text-t.file),readyMs:ms(t.ready-t.file),
        wallMs:ms(t.ready-t.start),literalMs:ms(literalMs),searchMs:ms(t.found-t.query),
        plannedBeforeFile:bytes(t.beforeFile),plannedBeforeQuery:bytes(t.beforeQuery),
        plannedAfterQuery:bytes(t.requests)-bytes(t.beforeQuery),
        paragraphs:result.rows.length,hash,hit,requests:t.requests.length}));
    }
  } finally {await page.close();}
}

const sites=[];
let browser;
try {
  for(const [name,directory] of [['baseline',process.env.BASELINE_DIR],['candidate',process.env.CANDIDATE_DIR||'dist']]) {
    if (directory) sites.push({name,...await serve(0,{directory,prefix:'/tinyasr-gpu/'})});
  }
  browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
  for(let pair=1;pair<=pairs;pair++) {
    for(const site of pair%2?sites:sites.slice().reverse()) await measure(browser,site,pair);
  }
} finally {
  await browser?.close();
  for(const {server} of sites) server.close();
  clearInterval(timer);
  host.close();
}
