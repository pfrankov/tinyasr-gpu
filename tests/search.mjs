// Both hour-long samples, the real search model and a single chronological
// cursor. --public runs the actual Pages app without any request interception.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { searchModelFor } from '../web/search-models.js';
import {rankModelFor} from '../web/rank-models.js';
import { enDemo, ruDemo, fixture, reply, spec, stubAppModels, voiceUrls, waitForResult } from './pinned.mjs';

const published = process.argv.includes('--public');
const standalone = process.argv.includes('--standalone');
const network = published || process.argv.includes('--network');
const {server,url} = published ? {url:'https://pfrankov.github.io/tinyasr-gpu/'} :
  standalone ? {url:pathToFileURL(resolve('target/instant-voice-to-text.html')).href} :
  await serve(0, {prefix:'/tinyasr-gpu/'});
const kind = ({chromium,webkit,firefox})[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(kind === chromium ? {channel:process.env.CHROME_CHANNEL, args:['--mute-audio']} : {});
const failures = [];

// Time the actual input handler, worker round trip and updated layout.
// Walk each result list separately so navigation is outside the timing.
async function benchmark(page, code, paraphrase, expected) {
  const {default:cases} = await import('./fixtures/search.json', {with:{type:'json'}});
  const runs = await page.evaluate(async ({queries,paraphrase}) => {
    const field = document.getElementById('query');
    const find = field.closest('.find');
    const row = () => document.querySelector('#text p.found');
    const run = (phrase, paste = false) => new Promise((resolve,reject) => {
      const observer = new MutationObserver(() => {
        if (find.ariaBusy !== 'false') return;
        observer.disconnect();
        clearTimeout(timer);
        if (!document.getElementById('retrySearch').hidden) return reject(Error('Search unavailable'));
        (row() ?? find).getBoundingClientRect();
        resolve(performance.now() - start);
      });
      const timer = setTimeout(() => { observer.disconnect(); reject(Error('Search timed out')); }, 5000);
      observer.observe(find,{attributes:true,attributeFilter:['aria-busy']});
      field.value = phrase;
      const start = performance.now();
      field.dispatchEvent(paste ? new InputEvent('input',{inputType:'insertFromPaste',data:phrase}) : new Event('input'));
    });
    const times = [], matches = [];
    for (let i = 0; i < 5; i++) {
      for (const [phrase] of queries) {
        const elapsed = await run(phrase);
        if (i === 0) {
          const list = [];
          const count = Number(document.getElementById('counter').textContent.split(' / ')[1]) || 0;
          for (let j = 0; j < count; j++) {
            list.push(row().querySelector('time').textContent);
            document.getElementById('next').click();
          }
          matches.push(list);
        }
        times.push(elapsed);
      }
    }
    // Clear stops the search worker. Measure a new worker with local weights
    // separately, with and without time to prepare before the first paste.
    const startup = [];
    for (const leadMs of [0,300,300,0,0,300]) {
      document.getElementById('clearQuery').click();
      field.blur();
      const start = performance.now();
      field.focus({preventScroll:true});
      if (leadMs) await new Promise(resolve => setTimeout(resolve,leadMs));
      const focusMs = performance.now()-start;
      const answerMs = await run(paraphrase,true);
      startup.push({leadMs,focusMs,answerMs,found:row().querySelector('time').textContent});
    }
    return {times,matches,startup};
  },{queries:cases[code],paraphrase});
  for (const item of runs.startup) assert.equal(item.found,expected);
  // Ground each query in the spoken passage. A different ASR cut can
  // move a timestamp or put two relevant phrases in the same paragraph.
  const rows=await page.locator('#text p time').evaluateAll(list=>list.map(node=>({
    start:Number(node.dateTime.slice(2,-1)), time:node.textContent
  })));
  assert.ok(rows.length && rows.every((row,i)=>Number.isFinite(row.start) && (!i||row.start>=rows[i-1].start)));
  const details = cases[code].map(([term,seconds],i) => {
    const expected=[...new Set(seconds.map(t=>rows.findLast(row=>row.start<=t).time))];
    const found = runs.matches[i];
    const ok = expected.length ? expected.some(t=>found.includes(t)) : !found.length;
    return {term,seconds,expected,found,ok};
  });
  runs.times.sort((a,b)=>a-b);
  const quantile = q => runs.times[Math.ceil(runs.times.length*q)-1];
  console.log(JSON.stringify({code, browser:browser.version(),n:runs.times.length,
    medianMs:quantile(.5),p95Ms:quantile(.95),times:runs.times,startup:runs.startup,details}));
}

async function run(code) {
  const ru = code === 'ru';
  const page = await browser.newPage({locale:ru?'ru-RU':'en-US', colorScheme:ru?'light':'dark',
    viewport:{width:1280,height:730}, reducedMotion:'reduce'});
  page.setDefaultTimeout(90000);
  const el = id => page.locator('#'+id);
  const found = page.locator('#text p.found');
  const time = () => found.locator('time').textContent();
  const number = async () => (await el('counter').textContent()).split(' / ').map(Number);
  const settled = () => page.locator('.find[aria-busy=false]').waitFor();
  const save = async () => {
    const [d] = await Promise.all([page.waitForEvent('download'),el('save').click()]);
    return readFile(await d.path(),'utf8');
  };
  const model = spec(code);
  const files = searchModelFor(code).files;
  const allowed = files.map(f => f.url), requests = [];
  let reviewing = false;
  page.on('pageerror', e => failures.push(e.message));
  page.on('request', req => {
    const u = req.url();
    if (req.method() !== 'GET' || req.postData()) failures.push('Unexpected request payload');
    if (req.redirectedFrom() || /^(blob|data|file):/.test(u)) return;
    if (u.startsWith(url)) {
      if (reviewing && u !== url+'search-worker.js') failures.push('Unexpected app request during search');
      return;
    }
    if (allowed.includes(u)) {
      requests.push(u);
      if (req.headers().referer || req.headers().cookie) failures.push('Identifying header');
    } else if (![model.url,rankModelFor(code)?.url,...voiceUrls].includes(u)) failures.push('Unexpected connection to '+new URL(u).hostname);
  });
  const release = Promise.withResolvers();
  if (!network) {
    await stubAppModels(page,model);
    for (const f of files) {
      const bytes = await fixture(f);
      await page.route(f.url, async r => { await release.promise; await reply(r,bytes); });
    }
  }
  await page.goto(url);
  if (ru) {
    // Cache the regular recognition path for the offline upload at the end.
    // The sample itself must also work with this worker already initialized.
    await el('audio').setInputFiles('tests/fixtures/ru.wav');
    await waitForResult(page);
    assert.match(await el('text').innerText(),/полчаса/);
    await el('again').click();
    await el('browse').waitFor();
  }
  await el('example').click();
  await waitForResult(page,{timeout:180000});
  const original = await save();
  assert.equal(original.trimEnd().split('\n').length,ru?ruDemo.rows:enDemo.rows);
  const query = el('query');
  reviewing = true;
  assert.equal(await page.locator('.find input').count(),1);
  await query.fill('[.*?]');
  assert.equal(await el('counter').textContent(),ru?'Нет':'None');
  assert.deepEqual(requests,[]);
  const workers = new Set(page.workers());
  // "лодка" and "лодке" now share one paragraph. Exercise navigation
  // between distinct literal and semantic hits (рыбак and рыболов).
  const term = ru?'рыбак':'lonely';
  const first = ru?'35:20':'00:37';
  const extra = ru?'32:16':'30:21';
  const incoming = Promise.all(files.map(f => page.waitForRequest(f.url)));
  await query.fill(term);
  assert.equal(await time(),first);
  await incoming;
  if (!network) {
    // The first hit and keyboard remain usable during a stalled download.
    assert.deepEqual(await number(),ru?[1,1]:[1,3]);
    assert.equal(await found.locator('mark').count(),1);
    await query.fill(ru?'Александр':'day');
    await query.fill(term);
    if (!ru) await query.press('Enter');
    release.resolve();
  }
  await settled();
  assert.ok(await el('retrySearch').isHidden());
  assert.deepEqual(requests.slice().sort(),allowed.slice().sort());
  assert.equal(await time(),!network && !ru?'51:34':first);
  const [index,count] = await number();
  assert.ok(count >= (ru?2:4));
  const visited = [];
  for (let i=0; i<count; i++) {
    const [n,total] = await number();
    assert.equal(total,count);
    assert.equal(n,1+(index-1+i)%count);
    visited[n-1] = await time();
    await query.press('Enter');
  }
  assert.deepEqual(visited,visited.slice().sort());
  assert.equal(new Set(visited).size,visited.length);
  assert.ok(visited.includes(extra));
  if (ru) {
    await query.fill('лодка');
    await settled();
    assert.equal(await time(),'55:58');
    assert.match(await found.locator('bdi').innerText(),/лодка.*в лодке/);
    await query.fill(term);
    await settled();
  }
  await query.press('Shift+Enter');
  assert.equal(await time(),visited[(index-2+count)%count]);
  await el('next').click();
  assert.equal(await time(),visited[index-1]);
  assert.equal(await el('player').evaluate(p=>p.currentTime),0);
  const paraphrase = ru?ruDemo.phrase:enDemo.phrase;
  const expected = ru?ruDemo.time:enDemo.time;
  await query.fill(paraphrase);
  await settled();
  assert.equal(await time(), expected);
  assert.equal(await found.locator('mark').count(),0);
  assert.match(await found.locator('bdi').innerText(),ru?/на берег самовар.*разливала чай/:/girl was crying/);
  assert.equal(await save(),original);
  assert.equal(await el('player').evaluate(p=>p.currentTime),0);
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>{
    const active = document.querySelector('#text p.found').getBoundingClientRect();
    const pane = document.querySelector('#text').getBoundingClientRect();
    return active.top >= pane.top && active.bottom <= pane.bottom;
  },undefined,{timeout:5000});
  await found.locator('.stamp').click();
  await page.waitForFunction(()=>!document.getElementById('player').seeking);
  assert.equal(await el('timeLabel').textContent(),expected);

  // A cached search still works after clearing the field stops its worker.
  const worker = page.workers().find(w => !workers.has(w));
  assert.ok(worker);
  await Promise.all([worker.waitForEvent('close',{timeout:5000}),el('clearQuery').click()]);
  assert.equal(await found.count(),0);
  assert.equal(await el('counter').textContent(),'');
  if (!network) await page.unrouteAll({behavior:'wait'});
  await page.context().setOffline(true);
  await query.fill(paraphrase);
  await settled();
  assert.equal(await time(),expected);
  assert.equal(requests.length,2);
  await query.fill(ru?'страховка электромобиля':'electric vehicle insurance');
  await settled();
  assert.equal(await found.count(),0);
  assert.equal(await el('counter').textContent(),ru?'Нет':'None');
  await query.fill(term);
  await settled();
  assert.equal(await time(),first);
  if (process.argv.includes('--benchmark')) await benchmark(page,code,paraphrase,expected);
  if (ru) {
    const active = page.workers().find(w=>!workers.has(w));
    assert.ok(active);
    await Promise.all([
      active.waitForEvent('close',{timeout:5000}),
      page.locator('#text').drop({files:'tests/fixtures/ru.wav'})
    ]);
    await waitForResult(page);
    assert.equal(await el('filename').textContent(),'ru.wav');
    assert.equal(await query.inputValue(),'');
    assert.equal(await found.count(),0);
    assert.match(await el('text').innerText(),/полчаса/);
  }
  const closing = page.workers().map(w=>w.waitForEvent('close',{timeout:5000}));
  await el('home').click();
  await el('browse').waitFor();
  await Promise.all(closing);
  assert.equal(page.workers().length,0);
  assert.equal(await query.inputValue(),'');
  await page.locator('footer summary').click();
  await el('forgetSearch').click();
  await el('forgetSearch').waitFor({state:'hidden'});
  assert.ok(await el('forget').isVisible() && await el('forgetSpeakers').isVisible());
  console.log(code, visited.join(', '), paraphrase,expected,'offline reuse, independent eviction and cleanup passed');
  await page.close();
}
try {
  for (const code of ['ru','en']) await run(code);
  assert.deepEqual(failures,[]);
} finally {
  await browser.close();
  server?.close();
}
