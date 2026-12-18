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
  const page = await setup('ru');
  const el = id=>page.locator('#'+id);
  const query = el('query');
  const active = page.locator('#text p.found time');
  const done = ()=>page.locator('.find[aria-busy=false]').waitFor({timeout:5000});
  const gate = Promise.withResolvers();
  const files = searchModelFor('ru').files;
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
  await el('retrySearch').waitFor();
  assert.equal(await active.innerText(),'00:30');
  assert.equal(await el('counter').textContent(),'1 / 1');
  const attempts = requests;
  await query.fill('сокращение');
  await query.fill(term);
  await page.clock.fastForward(1000);
  assert.equal(requests,attempts,'No automatic retry loop');
  mode = 'good';
  await el('retrySearch').click();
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
  // Finish while the model is still opening. The last incomplete batch
  // must be indexed even if the previous acknowledgement arrives later.
  await query.blur();
  await page.evaluate(lines=>{
    window.indexed.length = 0;
    start(lines,'WebGPU');
    reader.finishReader(lines.length*10);
  },Array.from({length:73},(_,i)=>docs[i===1 ? 1 : 0]));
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
    page.evaluate(text=>start(Array(9).fill(text),'WebGPU'),docs[0])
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
  assert.deepEqual(errors,[]);
  console.log('Cancelled and corrupt search downloads, retry, streaming, regroup, idle release and session cache passed.');
} finally {
  await browser.close();
  server.close();
}
