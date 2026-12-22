// Hold every response to check which gesture starts each download.
// The picker and protected drag checks run in CI without model downloads.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { searchModelFor } from '../web/search-models.js';
import { voiceModels } from '../web/voice-models.js';
import {rankModelFor} from '../web/rank-models.js';
import { archive, fixture, reply, spec, voiceWeights, waitForResult } from './pinned.mjs';

async function session(browser, url, code, action, complete = false) {
  const page = await browser.newPage({locale:'en-US',reducedMotion:'reduce'});
  const speech = spec(code), search = searchModelFor(code)?.files ?? [];
  const rank=rankModelFor(code);
  const files = [speech, ...voiceModels, ...search, rank].filter(Boolean);
  const initial = [speech,rank,...(action==='offline'?voiceModels:[])].filter(Boolean);
  const ids = list => list.map(file=>files.indexOf(file)).sort();
  const gates = files.map(()=>Promise.withResolvers());
  const requests = [], failures = [];
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>failures.push(e.message));
  page.on('request',req=>{
    if (req.url().startsWith('https://')) {
      const i = files.findIndex(file=>file.url===req.url());
      requests.push(i<0 ? new URL(req.url()).pathname : i);
    }
  });
  await page.addInitScript(()=>{
    const fetchResource = window.fetch;
    window.weights = [];
    document.addEventListener('click',event=>{
      if (event.target.id==='audio') window.beforeChooser = weights.length;
    },true);
    window.fetch = (src, init) => {
      if (/^https:\/\//.test(src)) {
        const weight = {url:src, priority:init.priority, aborted:false};
        weights.push(weight);
        init.signal.addEventListener('abort',()=>weight.aborted=true,{once:true});
      }
      return fetchResource(src,init);
    };
  });
  await page.route(/^https:\/\//, async route=>{
    const request = route.request();
    const i = files.findIndex(file=>file.url===request.url());
    if (i<0 || request.method()!=='GET' || request.postData() || request.headers().referer || request.headers().cookie) {
      failures.push('Unexpected outbound request for '+new URL(request.url()).origin);
      return route.abort();
    }
    const body = await gates[i].promise;
    if (body) await reply(route,body);
    else await route.abort().catch(()=>{});
  });
  const target = id=>page.locator('#'+id);
  try {
    await page.goto(url);
    await target('prepare').waitFor();
    const origins = await page.locator('link[rel=preconnect]').evaluateAll(links=>
      links.map(link=>[new URL(link.href).origin,link.crossOrigin]));
    for (const origin of ['https://raw.githubusercontent.com','https://huggingface.co','https://us.aws.cdn.hf.co']) {
      assert.ok(origins.some(([host,mode])=>host===origin && mode==='anonymous'));
    }
    await target('example').focus();
    if (code!=='en') await target('language').selectOption(code);
    const bytes = files.filter(f=>!search.includes(f)).reduce((n,f)=>n+(f.gzipSize ?? f.size),0);
    const size = (bytes / 1e6).toLocaleString('en',{maximumFractionDigits:1});
    await target('modelStatus').filter({hasText:size+' MB'}).waitFor();
    await target('browse').focus();
    await page.evaluate(()=>{
      const drag = new DataTransfer();
      drag.setData('text/plain','not a file');
      window.dispatchEvent(new DragEvent('dragenter',{dataTransfer:drag}));
    });
    assert.deepEqual(requests,[]);
    const pending = Promise.all(initial.map(file=>page.waitForRequest(file.url)));
    let picker;
    if (action==='picker') {
      [picker] = await Promise.all([page.waitForEvent('filechooser'),target('browse').click()]);
    } else if (action==='drag') {
      // The browser does not grant access to file bytes on dragenter.
      await page.evaluate(()=>{
        for (const type of ['dragenter','dragenter','dragover']) {
          const event = new Event(type,{bubbles:true,cancelable:true});
          Object.defineProperty(event,'dataTransfer',{value:{
            types:['Files'],items:[{kind:'file'}],get files(){throw Error('File inspected before drop');}
          }});
          document.getElementById('title').dispatchEvent(event);
        }
      });
    } else await target('prepare').click();
    await pending;
    assert.deepEqual(requests.slice().sort(),ids(initial));
    assert.equal(await target('audio').evaluate(el=>el.files.length),0);
    if (picker) assert.equal(await page.evaluate(()=>window.beforeChooser),initial.length);
    const trace = await page.evaluate(()=>weights);
    assert.equal(trace.find(r=>r.url===speech.url).priority,'high');
    assert.deepEqual(trace.map(r=>r.url).sort(),initial.map(f=>f.url).sort());
    if (rank) assert.equal(trace.find(r=>r.url===rank.url).priority,'high');
    if (!complete) {
      if (picker) await target('audio').dispatchEvent('cancel');
      else if (action==='drag' && !search.length) {
        await target('title').dispatchEvent('dragleave');
        assert.ok(await page.locator('.drag-cue').isVisible());
        await target('title').dispatchEvent('dragleave');
        assert.ok(await page.locator('.drag-cue').isHidden());
      } else if (action==='drag') await target('language').selectOption('en');
      else await target('prepare').click();
      await page.waitForFunction(()=>weights.every(w=>w.aborted));
      assert.equal(page.workers().length,0);
    } else {
      const delayedCache = !url.startsWith('file:') && browser.browserType() === chromium;
      if (delayedCache) await page.evaluate(keys=>{
        // Hold only the speculative cache writes shared with recognition.
        Object.defineProperty(navigator,'deviceMemory',{value:8});
        window.persist = Promise.withResolvers();
        window.saving = 0;
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(value,key) {
          if (this.name==='weights' && keys.includes(key)) {
            const tx = this.transaction, complete = tx.oncomplete;
            tx.oncomplete = e=>{
              window.saving++;
              persist.promise.then(()=>complete.call(tx,e));
            };
          }
          return put.call(this,value,key);
        };
      },initial.map(f=>f.gzipSha256??f.sha256));
      const speakers=Promise.all(voiceModels.map(f=>page.waitForRequest(f.url)));
      await picker.setFiles('tests/fixtures/ru.wav');
      await speakers;
      assert.deepEqual(requests.slice().sort(),ids([...initial,...voiceModels]));
      await target('transfer').waitFor();
      gates[0].resolve(await archive(speech));
      if (rank) gates.at(-1).resolve(await fixture(rank));
      // Speech can finish while both other groups are still offline.
      await target('again').waitFor({timeout:60000});
      assert.match(await target('text').innerText(),/полчаса/);
      await target('query').focus();
      await target('query').fill('по');
      assert.deepEqual(requests.slice().sort(),ids([...initial,...voiceModels]));
      const related=Promise.all(search.map(f=>page.waitForRequest(f.url)));
      await target('query').fill('полчаса');
      assert.equal(await page.locator('#text mark').count(),1);
      await target('query').fill('прогулка по селу');
      await page.locator('.find[aria-busy=true]').waitFor();
      await related;
      for (const [i,f] of voiceModels.entries()) gates[i+1].resolve(await voiceWeights(f));
      await waitForResult(page);
      assert.ok(await target('notice').isHidden());
      assert.equal(await page.locator('.find').getAttribute('aria-busy'),'true');
      for (const [i,f] of search.entries()) gates[i+1+voiceModels.length].resolve(await fixture(f));
      await page.locator('.find[aria-busy=false]').waitFor();
      assert.equal(await target('searchStatus').textContent(),'');
      if (delayedCache) {
        await page.waitForFunction(count=>window.saving===count,initial.length);
        await page.evaluate(()=>persist.resolve());
      }
      // An empty list and a worker I/O failure look the same in the word
      // editor. Verify the actual decoder reply, including in local WebKit.
      await target('clearQuery').click();
      await page.evaluate(()=>{
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function(data,...args) {
          if (data.type==='alternatives') {
            this.addEventListener('message', event=>window.reviewReply=event.data.type, {once:true});
          }
          return send.call(this,data,...args);
        };
      });
      await page.locator('#text i[data-word]').nth(3).dblclick();
      await page.waitForFunction(()=>window.reviewReply);
      assert.equal(await page.evaluate(()=>window.reviewReply),'alternatives');
      await page.locator('#wordDialog [data-dismiss]').first().click();
      await target('again').click();
      await page.getByText('Models saved in this browser',{exact:true}).waitFor();
      assert.deepEqual(requests.slice().sort(),ids(files));
    }
    assert.deepEqual(failures,[]);
    console.log(browser.version(),code,action,initial.length,'initial requests',complete?'shared with recognition':'cancelled');
  } finally {
    for (const gate of gates) gate.resolve();
    await page.unrouteAll({behavior:'wait'});
    await page.close();
  }
}

export async function checkPreload(browser, url, withModels) {
  await session(browser,url,'en','picker');
  await session(browser,url,'uk','drag');
  await session(browser,url,'am','drag');
  await session(browser,url,'ru','offline');
  if (withModels) await session(browser,url,'ru','picker',true);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const standalone = process.argv.includes('--standalone');
  const {server,url} = standalone ? {url:pathToFileURL(resolve('target/instant-voice-to-text.html')).href} :
    await serve(0,{prefix:'/tinyasr-gpu/'});
  const kind = {chromium,webkit,firefox}[process.env.BROWSER || 'chromium'];
  let browser;
  try {
    browser = await kind.launch(kind === chromium ? {channel:process.env.CHROME_CHANNEL} : {});
    await checkPreload(browser,url,!process.argv.includes('--no-models'));
  } finally {
    await browser?.close();
    server?.close();
  }
}
