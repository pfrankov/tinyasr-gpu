// Test the reader independently of recognition speed with timed paragraphs
// and byte-identical models. No checkpoint or transcription is built into CI.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { searchModelFor } from '../web/search-models.js';
import { fixture, reply } from './pinned.mjs';

const {server,url} = await serve();
const browser = await chromium.launch({channel:process.env.CHROME_CHANNEL});
const errors = [];
const docs = [
  'Яркое солнце зашло за горы, пошёл дождь.',
  'Нет средств, урезаем расходы на треть и согласуем с финансовым отделом каждую покупку.',
  'Мария уходит отдыхать на две недели в августе, замещать её будет Сергей.',
  'В прошлом году обсуждали сокращение бюджета.'
];
const term = 'сокращение бюджета';

async function setup(code, blocked = false) {
  const page = await browser.newPage({locale:'en-US', reducedMotion:'reduce'});
  page.on('pageerror', e=>errors.push(e.message));
  if (blocked) await page.addInitScript(()=>Object.defineProperty(window,'indexedDB',{
    get(){throw new DOMException('Unavailable','SecurityError');}
  }));
  await page.clock.install();
  await page.goto(url);
  await page.locator('#language').selectOption(code);
  await page.evaluate(async()=>{
    window.reader = await import('./reader.js');
    const {showResult} = await import('./display.js');
    window.start = (lines,backend)=>{
      showResult(true);
      document.getElementById('waiting').hidden = true;
      reader.resetReader();
      window.parts = [];
      window.add = text=>{
        const start = parts.length * 10;
        const part = {text,start,end:start+10,words:[],backend};
        parts.push(part);
        reader.addWindow(part);
      };
      lines.forEach(add);
    };
  });
  return page;
}

try {
  // A connection hint can rule out an automatic transfer, never a saved
  // table. Exact hits and keyboard navigation must work without the worker.
  for (const reason of ['offline','saveData']) {
    const p=await setup('ru');
    const requests=[];
    await p.route('https://**/*',route=>{
      requests.push(route.request().url());
      return route.abort();
    });
    if (reason==='offline') await p.context().setOffline(true);
    else await p.evaluate(()=>Object.defineProperty(navigator,'connection',{value:{saveData:true}}));
    await p.evaluate(lines=>start([...lines,lines.at(-1)],'WebGPU'),docs);
    const q=p.locator('#query');
    await q.fill(term);
    await p.locator('.find[aria-busy=false]').waitFor({timeout:3000});
    assert.equal(await p.locator('#counter').textContent(),'1 / 2');
    await q.press('Enter');
    assert.equal(await p.locator('#text p.found time').innerText(),'00:40');
    await q.fill('другой запрос');
    assert.equal(await p.locator('#counter').textContent(),'None');
    assert.equal(await p.locator('#searchStatus').textContent(),'');
    assert.equal(p.workers().length,0);
    assert.deepEqual(requests,[],reason);
    await p.close();
  }
  const page = await setup('ru');
  const el = id=>page.locator('#'+id);
  const query = el('query');
  const active = page.locator('#text p.found time');
  const done = ()=>page.locator('.find[aria-busy=false]').waitFor({timeout:5000});
  const gate = Promise.withResolvers();
  const files = searchModelFor('ru').files;
  const stalled=await setup('ru');
  const blocked=Promise.withResolvers();
  await stalled.route('https://**/*', async r=>{
    await blocked.promise;
    await r.abort().catch(()=>{});
  });
  await stalled.evaluate(lines=>start(lines),docs);
  await Promise.all([...files.map(f=>stalled.waitForRequest(f.url)),stalled.locator('#query').fill(term)]);
  assert.equal(await stalled.locator('#counter').textContent(),'1 / 1');
  await stalled.clock.fastForward(15001);
  await stalled.locator('.find[aria-busy=false]').waitFor({timeout:3000});
  assert.equal(await stalled.locator('#counter').textContent(),'1 / 1');
  assert.equal(await stalled.locator('#searchStatus').textContent(),'');
  blocked.resolve();
  await stalled.close();
  // A stalled same-origin worker script must not leave the reader pending
  // after the two weight transfers have completed. Run the signal timeout
  // on the same test clock as the stalled model above.
  const script=await setup('ru'), scriptGate=Promise.withResolvers();
  await script.evaluate(()=>{
    AbortSignal.timeout=ms=>{
      const controller=new AbortController();
      setTimeout(()=>controller.abort(),ms);
      return controller.signal;
    };
  });
  await script.route('**/search-worker.js',async route=>{
    await scriptGate.promise;
    await route.abort().catch(()=>{});
  });
  for (const file of files) await script.route(file.url,async route=>reply(route,await fixture(file)));
  await script.evaluate(lines=>start(lines),docs);
  await Promise.all([script.waitForRequest('**/search-worker.js'),script.locator('#query').fill(term)]);
  await script.waitForFunction(async files=>{
    const {groupState}=await import('./models.js');
    return await groupState(files)==='saved';
  },files);
  await script.clock.fastForward(15001);
  await script.locator('.find[aria-busy=false]').waitFor({timeout:3000});
  assert.equal(await script.locator('#counter').textContent(),'1 / 1');
  assert.equal(await script.locator('#searchStatus').textContent(),'');
  scriptGate.resolve();
  await script.close();
  let mode = 'stall', requests = 0;
  for (const f of files) {
    const good = await fixture(f);
    const bad = Buffer.from(good);
    bad[bad.length - 1] ^= 1;
    await page.route(f.url,async route=>{
      requests++;
      if (mode === 'stall') {
        await gate.promise;
        return route.abort().catch(()=>{});
      }
      return reply(route,mode === 'broken' ? bad : good).catch(e=>{
        if (!route.request().failure()) throw e;
      });
    });
  }
  await page.evaluate(lines=>start(lines),docs);
  await query.focus();
  await page.clock.fastForward(1000);
  assert.equal(requests,0,'Focusing a search field must not download a model');
  assert.equal(page.workers().length,0);
  await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
  await query.pressSequentially('abc');
  await query.fill('');
  assert.equal(requests,0,'A transient prefix can still be cancelled');
  const waiting = Promise.all(files.map(f=>page.waitForRequest(f.url)));
  // A paste is complete even with the typing timer paused.
  await query.evaluate((field,term)=>{
    field.value = term;
    field.dispatchEvent(new InputEvent('input',{inputType:'insertFromPaste',data:term}));
  },term);
  await waiting;
  await page.clock.resume();
  await el('home').click();
  gate.resolve();
  await el('browse').waitFor();
  assert.equal(page.workers().length,0);

  mode = 'broken';
  await page.evaluate(lines=>start(lines),docs);
  await query.fill(term);
  await done();
  assert.equal(await el('retrySearch').count(),0);
  assert.equal(await el('searchStatus').textContent(),'');
  assert.equal(await page.locator('#notice:visible,#problem:visible').count(),0);
  assert.equal(page.workers().length,0);
  assert.equal(await active.innerText(),'00:30');
  assert.equal(await el('counter').textContent(),'1 / 1');
  const attempts = requests;
  assert.equal(attempts,4,'Both requests started once on each of two recordings');
  await query.fill('комета');
  assert.equal(await el('counter').textContent(),'None');
  assert.equal(await el('searchStatus').textContent(),'');
  await query.fill('сокращение');
  await query.fill(term);
  await page.clock.fastForward(1000);
  assert.equal(requests,attempts,'No automatic retry loop');
  mode = 'good';
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await done();
  assert.equal(await active.innerText(),'00:30','Adding an earlier passage keeps the selection');
  assert.equal(await el('counter').textContent(),'2 / 2');
  await query.press('Shift+Enter');
  assert.equal(await active.innerText(),'00:10');
  assert.equal(await el('counter').textContent(),'1 / 2');
  assert.equal(page.workers().length,1);
  const settled = requests;
  await page.evaluate(()=>{
    const q = document.getElementById('query');
    for (const term of ['расходы','задержка доставки','первый отпуск']) {
      q.value=term;
      q.dispatchEvent(new Event('input'));
    }
  });
  await done();
  assert.equal(await active.innerText(),'00:20');
  await page.evaluate(()=>add('Когда у вас первый отпуск?'));
  await el('counter').filter({hasText:'1 / 2'}).waitFor();
  await page.evaluate(()=>{
    const first = {...parts[0],end:5};
    const next = {...parts[0],start:5,text:'Ожидается снег.'};
    reader.replaceTranscript([first,next,...parts.slice(1)],()=>{});
  });
  await done();
  assert.equal(await active.innerText(),'00:20');
  await query.press('Enter');
  assert.equal(await active.innerText(),'00:40');
  const stopped = page.workers()[0].waitForEvent('close',{timeout:5000});
  await page.clock.fastForward(61000);
  await stopped;
  assert.equal(page.workers().length,0);
  assert.equal(await active.innerText(),'00:40');
  // Time is stopped: a cache hit must never be held by the network debounce.
  await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
  await query.fill(term);
  await done();
  await page.clock.resume();
  assert.equal(requests,settled);
  // A saved model indexes the current paragraphs while the field is
  // empty. Typing a short prefix must keep this work for the real query.
  await el('clearQuery').click();
  await query.blur();
  await page.evaluate(()=>{
    const send = Worker.prototype.postMessage;
    window.indexed = [];
    Worker.prototype.postMessage = function(data, ...rest) {
      if (data.paragraphs) indexed.push([data.from ?? 0, data.paragraphs.length,
        data.paragraphs.filter(Number.isInteger)]);
      return send.call(this, data, ...rest);
    };
  });
  await query.focus();
  await page.waitForFunction(()=>indexed.length===1);
  assert.equal(await el('counter').textContent(),'');
  assert.equal(await active.count(),0);
  await query.fill('со');
  await query.fill(term);
  await done();
  assert.deepEqual(await page.evaluate(()=>indexed),[[0,6,[]],[6,0,[]]]);
  assert.equal(requests,settled);
  // Undo the earlier speaker split. Every remaining paragraph has a
  // vector already, even though its index in the timeline changed.
  await page.evaluate(()=>reader.replaceTranscript(parts,()=>{}));
  await done();
  assert.deepEqual(await page.evaluate(()=>indexed.at(-1)),[0,5,[0,2,3,4,5]]);
  assert.equal(await active.innerText(),'00:30');
  // Keep appending real rows before each worker response arrives. The
  // first result must be usable without waiting for the end of the stream.
  await page.evaluate(()=>{
    const send = Worker.prototype.postMessage;
    window.searchPasses = 0;
    Worker.prototype.postMessage = function (data, ...args) {
      const result = send.call(this, data, ...args);
      if (data.term && ++window.searchPasses <= 3) queueMicrotask(()=>add('И снова пошёл дождь.'));
      return result;
    };
    const find = document.querySelector('.find');
    const observer = new MutationObserver(()=>{
      if (find.ariaBusy === 'false') {
        window.firstAnswer = window.searchPasses;
        observer.disconnect();
        Worker.prototype.postMessage = send;
      }
    });
    observer.observe(find,{attributes:true,attributeFilter:['aria-busy']});
  });
  await query.fill('экономия средств');
  await done();
  assert.equal(await page.evaluate(()=>window.firstAnswer),1);
  assert.equal(await active.innerText(),'00:10');
  await page.evaluate(lines=>start(lines.slice(0,1)),docs);
  assert.equal(await query.inputValue(),'');
  assert.equal(await active.count(),0);
  await page.evaluate(()=>start(['Да, один.', 'Да, два.', 'Да, три. Потом.']));
  await query.fill('да');
  await query.press('Shift+Enter');
  assert.equal(await el('counter').textContent(),'3 / 3');
  assert.equal(await active.innerText(),'00:20');
  await page.evaluate(()=>reader.replaceTranscript([
    parts[0],parts[1],{...parts[2],end:25,text:'Да, три.'},{...parts[2],start:25,text:'Потом.'}
  ],()=>{}));
  assert.equal(await el('counter').textContent(),'3 / 3');
  assert.equal(await active.innerText(),'00:20');
  // A cached model should not allocate a worker for an untouched recording.
  // Focus prepares the cache, including the last incomplete batch.
  await query.blur();
  await page.evaluate(lines=>{
    window.indexed.length = 0;
    start(lines,'WebGPU');
    reader.finishReader(lines.length*10);
  },Array.from({length:73},(_,i)=>docs[i===1 ? 1 : 0]));
  await page.clock.fastForward(1000);
  assert.equal(page.workers().length,0);
  assert.deepEqual(await page.evaluate(()=>indexed),[]);
  await query.focus();
  await page.waitForFunction(()=>indexed.length>=4);
  assert.deepEqual(await page.evaluate(()=>indexed),[[0,24,[]],[24,24,[]],[48,24,[]],[72,1,[]]]);
  assert.equal(await query.inputValue(),'');
  assert.equal(await el('counter').textContent(),'');
  await page.evaluate(text=>{
    for(let i=0;i<24;i++)add(text);
    const input=document.getElementById('query');
    input.value='экономия средств';
    input.dispatchEvent(new InputEvent('input',{inputType:'insertFromPaste'}));
  },docs[0]);
  await done();
  assert.equal(await active.innerText(),'00:10');
  assert.equal(requests,settled);
  // Spare the CPU when the recognizer switches away from the GPU.
  // The page can post the initial batch before Playwright observes creation.
  // Listen before resetting the previous document and track this exact worker.
  const [background] = await Promise.all([
    page.waitForEvent('worker',{timeout:5000}),
    page.evaluate(text=>{
      document.getElementById('query').blur();
      start(Array(9).fill(text),'WebGPU');
      document.getElementById('query').focus();
    },docs[0])
  ]);
  await page.waitForFunction(()=>indexed.at(-1)[1]===9);
  const cancelled = background.waitForEvent('close',{timeout:5000});
  await page.evaluate(text=>reader.addWindow({start:90,end:100,words:[],text,backend:'CPU'}),docs[1]);
  await cancelled;
  assert.equal(page.workers().length,0);
  await query.fill('экономия средств');
  await done();
  assert.equal(await active.innerText(),'01:30');
  // Only the first 512 paragraphs are speculative. Explicit search covers
  // a unique semantic match beyond the limit, without redoing the prefix.
  await query.blur();
  await page.evaluate(([a,b])=>{
    window.indexed.length = 0;
    start([...Array(521).fill(a),b],'WebGPU');
    reader.finishReader(5220);
  },docs);
  await query.focus();
  await page.waitForFunction(()=>indexed.some(([from,n])=>from+n>=512));
  assert.deepEqual(await page.evaluate(()=>indexed.at(-1)),[504,8,[]]);
  await query.fill('экономия средств');
  await done();
  assert.deepEqual(await page.evaluate(()=>indexed.at(-1)),[512,10,[]]);
  assert.equal(await active.getAttribute('datetime'),'PT5210S');
  assert.equal(requests,settled);
  const closed = page.workers()[0].waitForEvent('close',{timeout:5000});
  await page.evaluate(()=>reader.resetReader());
  await closed;
  assert.equal(page.workers().length,0);
  await page.close();

  // English interface, German recording, persistent storage denied.
  const german = await setup('de',true);
  let count = 0;
  for (const f of searchModelFor('de').files) {
    const bytes = await fixture(f);
    await german.route(f.url, r => { count++; return reply(r,bytes); });
  }
  await german.evaluate(()=>start([
    'Am Sonntag möchten wir unser neues Auto abholen.',
    'Unsere Mannschaft hat das letzte Fußballspiel der Saison gewonnen.',
    'Wir müssen die Ausgaben senken und unser Geld sparen.'
  ]));
  for (const [q,t] of [['Budget kürzen','00:20'],['Sieg beim Sport','00:10']]) {
    await german.locator('#query').fill(q);
    await german.locator('.find[aria-busy=false]').waitFor();
    assert.equal(await german.locator('#text p.found time').first().innerText(),t);
    await german.locator('#clearQuery').click();
  }
  assert.equal(count,2);
  await german.close();

  // The optional offline command saves just the selected search model.
  // A partial cache keeps its verified file and fetches only the missing one.
  const manual=await setup('ru');
  const saves=[];
  const first=await fixture(files[0]), second=await fixture(files[1]);
  const wait=Promise.withResolvers();
  await manual.route('https://**/*',async r=>{
    const url=r.request().url();
    saves.push(url);
    if (url===files[0].url) return reply(r,first);
    if (url!==files[1].url) return r.abort();
    if (saves.length<=2) {
      await wait.promise;
      return r.abort().catch(()=>{});
    }
    return reply(r,second);
  });
  await manual.locator('footer summary').click();
  const normalSize=await manual.locator('#modelStatus').textContent();
  const save=manual.locator('#saveSearch');
  await save.click();
  await manual.waitForFunction(async sha=>(await import('./models.js')).cacheState(sha).then(s=>s==='saved'),files[0].sha256);
  wait.resolve();
  await manual.locator('#forgetSearch').waitFor();
  assert.ok(await save.isVisible());
  assert.equal(await manual.locator('#problem').isVisible(),false);
  await save.click();
  await save.waitFor({state:'hidden'});
  assert.match(await manual.locator('#searchInfo').textContent(),/saved in this browser/);
  assert.equal(await manual.locator('#modelStatus').textContent(),normalSize);
  assert.deepEqual(saves.sort(),[files[0].url,files[1].url,files[1].url].sort());
  await manual.context().setOffline(true);
  await manual.evaluate(lines=>start(lines),docs);
  await manual.locator('#query').fill('экономия средств');
  await manual.locator('.find[aria-busy=false]').waitFor({timeout:3000});
  assert.equal(await manual.locator('#text p.found time').innerText(),'00:10');
  assert.equal(saves.length,3);
  await manual.close();

  // Storage denial still supports repeated queries in this tab, but must
  // never claim that the two temporary files survive a reload.
  const temporary=await setup('ru',true);
  let fetched=0;
  for (const [i,file] of files.entries()) {
    await temporary.route(file.url,r=>{fetched++;return reply(r,i?second:first);});
  }
  await temporary.locator('footer summary').click();
  await temporary.locator('#saveSearch').click();
  await temporary.locator('#searchInfo').filter({hasText:'until you close'}).waitFor();
  await temporary.locator('#saveSearch').click();
  await temporary.locator('#saveSearch').filter({hasText:'Save'}).waitFor();
  assert.equal(fetched,2);
  await temporary.context().setOffline(true);
  await temporary.evaluate(lines=>start(lines),docs);
  await temporary.locator('#query').fill('экономия средств');
  await temporary.locator('.find[aria-busy=false]').waitFor({timeout:3000});
  assert.equal(await temporary.locator('#text p.found time').innerText(),'00:10');
  assert.equal(fetched,2);
  await temporary.close();
  assert.deepEqual(errors,[]);
  console.log('Cancellation, silent search recovery, streaming, regrouping, idle release and session cache passed.');
} finally {
  await browser.close();
  server.close();
}
