// Run against a built page with a long spoken recording. The file is selected
// locally, never posted to our static server. Both downloads are read back.
import { chromium, firefox, webkit } from 'playwright';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { ruDemo, spec, voiceUrls, stubAppModels, stubAuxiliary, offlineAfterDownload, waitForResult } from './pinned.mjs';
import { silentMedia } from './silent.mjs';
import {rankModelFor} from '../web/rank-models.js';
const en=process.env.PAGE_LANGUAGE==='en';
const language=en?'en':'ru';
const model=spec(language);

const published=process.argv.includes('--public');
assert.ok(!(published && process.env.STANDALONE),'Choose either GitHub Pages or the standalone app');
const files=process.argv.slice(2).filter(file=>file!=='--public');
if(!files.length) files.push('--example');
const lead = Number(process.env.SAMPLE_LEAD_MS ?? 0);
assert.ok(Number.isFinite(lead) && lead>=0 && lead<=10000);
const kind=({chromium,firefox,webkit})[process.env.BROWSER || 'chromium'];
const browser=await kind.launch(kind===chromium?{channel:process.env.CHROME_CHANNEL,args:['--mute-audio']}:{});
const {server,url}=published ? {url:'https://pfrankov.github.io/tinyasr-gpu/'} :
  await serve(0,{prefix:'/tinyasr-gpu/'});
try {
  const page=await browser.newPage({acceptDownloads:true, locale:en?'en-GB':'ru-RU'});
  await page.addInitScript(silentMedia);
  // Capture copy requests without touching the system clipboard.
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.lastCopy=text;}}});
  });
  const problems=[];
  const weights=[model.url,...voiceUrls,...(process.env.STANDALONE ? await stubAuxiliary(page, language) :
    files.some(file=>file!=='--example') ? [rankModelFor(language).url] : [])];
  const requested=[];
  page.on('pageerror',e=>problems.push(e.message));
  page.on('request',req=>{
    // Follow signed storage redirects back to their pinned model URL.
    let source=req;
    while (source.redirectedFrom()) source=source.redirectedFrom();
    if (weights.includes(req.url())) requested.push(req.url());
    if(req.method()!=='GET' || req.postData() ||
        (!weights.includes(source.url()) && !req.url().startsWith(url) && !/^(blob|file):/.test(req.url()))) {
      problems.push(req.method()+' '+new URL(req.url()).origin);
    }
  });
  await page.addInitScript(()=>{
    const slice=Blob.prototype.slice;
    globalThis.largestRead=0;
    Blob.prototype.slice=function(start,end,...args){
      const part=slice.call(this,start,end,...args);
      globalThis.largestRead=Math.max(globalThis.largestRead,part.size);
      return part;
    };
    // Video inputs are read by the packet worker. Include those actual
    // slices in the same limit check as audio reads served by the page.
    function traceWorkerReads(){
      const slice=File.prototype.slice;
      let largest=0;
      File.prototype.slice=function(...args){
        const part=slice.apply(this,args);
        if(part.size>largest) self.postMessage({testRead:largest=part.size});
        return part;
      };
    }
    const create=URL.createObjectURL.bind(URL);
    URL.createObjectURL=blob=>create(blob.type==='text/javascript' ?
      new Blob(['('+traceWorkerReads.toString()+')();\n',blob],{type:blob.type}) : blob);
    window.Worker=class extends Worker{
      constructor(...args){
        super(...args);
        this.addEventListener('message',e=>{
          if(!e.data?.testRead)return;
          e.stopImmediatePropagation();
          globalThis.largestRead=Math.max(globalThis.largestRead,e.data.testRead);
        },true);
      }
    };
  });
  if(!published) await stubAppModels(page,model);
  await page.goto(process.env.STANDALONE?pathToFileURL(resolve('target/instant-voice-to-text.html')).href:url);
  if(process.env.STANDALONE) await offlineAfterDownload(page,model);
  assert.equal(await page.locator('html').getAttribute('lang'),language);
  // Observe actual DOM updates with no polling. These are wall times from
  // the user's action, separate from the speed based on computeMs.
  await page.evaluate(()=>{
    const id=name=>document.getElementById(name);
    let start, focus;
    function begin() {
      start=performance.now();
      window.latencyMs={};
      if (focus) window.latencyMs.focusBeforeClick=Math.round(start-focus);
      focus = undefined;
    }
    id('example').addEventListener('focus',()=>{focus=performance.now();},true);
    id('example').addEventListener('click',begin,true);
    id('audio').addEventListener('change',begin,true);
    const elapsed=()=>Math.round(performance.now()-start);
    new MutationObserver(()=>{
      const count=id('text').childElementCount;
      if(count) window.latencyMs.firstRow??=elapsed();
      if(count>=7) window.latencyMs.sevenRows??=elapsed();
      if(count>=20) window.latencyMs.twentyRows??=elapsed();
    }).observe(id('text'),{childList:true});
    new MutationObserver(()=>{
      if(!id('again').hidden) window.latencyMs.newFile??=elapsed();
    }).observe(id('again'),{attributes:true,attributeFilter:['hidden']});
    new MutationObserver(()=>{
      if(!id('result').classList.contains('processing')) window.latencyMs.finished??=elapsed();
    }).observe(id('result'),{attributes:true,attributeFilter:['class']});
  });
  assert.equal(await page.locator('#language').inputValue(),language);
  for (const file of files) {
    await page.evaluate(()=>{globalThis.largestRead=0});
    if (file === '--example') {
      if (lead) {
        await page.locator('#example').focus();
        await page.waitForTimeout(lead);
      }
      await page.locator('#example').click();
    } else {
      if ((await stat(file)).size===0) throw Error('Empty input');
      await page.locator('#audio').setInputFiles(file);
    }
    await waitForResult(page, {timeout:600000});
    assert.equal(await page.locator('#notice').isVisible(),false,await page.locator('#notice').textContent());
    const status=await page.locator('#status').textContent();
    assert.match(status,en?/^Done/:/^Готово/);
    const backend=await page.locator('#engine').textContent();
    if(process.env.REQUIRE_WEBGPU==='1') assert.equal(backend,'WebGPU');
    const rows=await page.locator('#text p').evaluateAll(list=>list.map(el=>{
      const name=el.querySelector('.speaker-name');
      return {time:el.querySelector('time').textContent,
        text:name ? name.textContent + ' — ' + name.nextElementSibling.textContent.trim() : el.lastElementChild.textContent};
    }));
    assert.ok(rows.length>1);
    if(file === '--example') {
      assert.match(status,en?/Done · 01:00:00/:/Готово · 01:00:00/);
      assert.equal(await page.locator('#text').getAttribute('lang'),language);
      if (en) {
        assert.equal(rows.length,274);
        assert.ok(rows.every(row=>row.text.startsWith((row.time < '28:18' ? 'Speaker 1' : 'Speaker 2')+' — ')));
        assert.match(rows[0].text,/It was a wonderful night/i);
        assert.match(rows.map(row=>row.text).join(' '),/you have survived/i);
        assert.match(rows.at(-1).text,/by day or by night/i);
        assert.equal(await page.locator('#filename').textContent(),'White Nights.opus');
      } else {
        assert.equal(rows.length,ruDemo.rows);
        assert.equal(await page.locator('.speaker-name').count(),0);
        assert.match(rows[0].text,/^Отчего это,? Александр/i);
        assert.match(rows.at(-1).text,/отца Лизы/i);
        assert.equal(await page.locator('#filename').textContent(),ruDemo.title+'.opus');
      }
    }
    assert.equal(await page.locator('#text time:visible').count(),rows.length);
    const expected=rows.map(r=>`[${r.time}] ${r.text}`).join('\n');
    await page.locator('#copy').click();
    assert.ok(await page.evaluate(text=>window.lastCopy===text,expected));
    const [dl]=await Promise.all([page.waitForEvent('download'),page.locator('#save').click()]);
    if (file==='--example') assert.equal(dl.suggestedFilename(),en?'White Nights.txt':ruDemo.title+'.txt');
    const actual=await readFile(await dl.path(),'utf8');
    assert.equal(actual.length,expected.length+1);
    assert.ok(actual===expected+'\n');
    const maxRead=await page.evaluate(()=>globalThis.largestRead);
    assert.ok(maxRead>0 && maxRead<=524288);
    assert.equal(await page.evaluate(()=>previewOnly.starts),0);
    const speed=await page.locator('#factor').textContent();
    assert.match(speed,/×$/);
    const latencyMs=await page.evaluate(()=>window.latencyMs);
    if(file==='--example') {
      assert.ok(latencyMs.firstRow<=latencyMs.sevenRows && latencyMs.sevenRows<=latencyMs.newFile);
      if(rows.length>=20) assert.ok(latencyMs.sevenRows<=latencyMs.twentyRows && latencyMs.twentyRows<=latencyMs.newFile);
      assert.ok(latencyMs.newFile<=latencyMs.finished);
    }
    console.log({language,file,status,speed,backend,segments:rows.length,maxRead,latencyMs,finalTime:rows.at(-1).time});
    if (process.env.STANDALONE && file==='--example') {
      // Download now must have prepared search as well as speech and voices.
      // The offline page has never sent a query before this point.
      await page.locator('#query').fill(en?'crying girl':ruDemo.phrase);
      await page.locator('.find[aria-busy=false]').waitFor();
      assert.ok(await page.locator('#retrySearch').isHidden());
      assert.equal(await page.locator('#text p.found time').textContent(),en?'12:38':ruDemo.time);
    }
    await page.locator('#again').click();
  }
  assert.deepEqual(problems,[]);
  if (published && files.includes('--example')) assert.deepEqual(requested.sort(),weights.sort());
} finally {
  await browser.close();
  server?.close();
}
