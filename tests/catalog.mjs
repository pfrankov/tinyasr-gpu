// Supply the 37 pinned .tzf.gz archives, both speaker checkpoints and a
// folder with one 16 kHz speech recording per language code, e.g. ru.wav.
// No weights or speech samples are downloaded or published by this test.
import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { access } from 'node:fs/promises';
import assert from 'node:assert/strict';
import {MAX_SAVED_WORDS} from '../web/suggestions.js';
import {rankModelFor} from '../web/rank-models.js';
import { serve } from '../scripts/serve.mjs';
import { catalog, spec, stubModel, stubSpeakers, voiceUrls, waitForResult } from './pinned.mjs';

const quality=process.argv.includes('--quality');
const [samples, ...only] = process.argv.slice(2).filter(x=>x!=='--quality');
if (!samples || !process.env.TINYASR_MODELS_DIR) {
  throw Error('TINYASR_MODELS_DIR=archives node tests/catalog.mjs samples [CODE...]');
}
for (const code of only) spec(code);
const models = catalog.models.flatMap(m => {
  const codes = m.languages.filter(c => only.length === 0 || only.includes(c));
  return codes.length ? [{ model: spec(codes[0]), codes }] : [];
});
assert.ok(models.length);
const {server,url} = await serve();
const browser = await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page = await browser.newPage();
  const requests = [];
  const voices = [];
  const faults = [];
  page.setDefaultTimeout(90000);
  page.on('pageerror',error=>faults.push(error.message));
  page.on('request',r=>{
    if (r.method() !== 'GET') faults.push(r.method());
    if (voiceUrls.includes(r.url())) voices.push(r.url());
    else if (!r.url().startsWith(url) && !r.url().startsWith('blob:')) requests.push(r.url());
  });
  for (const {model} of models) await stubModel(page, model);
  await stubSpeakers(page);
  if (quality) await page.addInitScript(()=>{
    window.lookup=[];
    window.Worker=class extends Worker {
      postMessage(message,transfer) {
        if (message.type==='alternatives') {
          this.addEventListener('message',({data})=>window.lookup.push(data.type),{once:true});
        }
        return super.postMessage(message,transfer);
      }
    };
  });
  await page.goto(url);
  assert.equal(await page.locator('#language option').count(),94);
  assert.deepEqual(requests,[]);
  assert.deepEqual(voices,[]);
  if (quality) {
    await page.locator('#openDictionary').click();
    await page.locator('#dictionaryTerms').fill('WebGPU | веб джи пи ю\nМарина Лосева\nİstanbul\n東京\nC++ | си плюс плюс');
    await page.locator('#saveDictionary').click();
    await page.reload();
    assert.equal(await page.locator('#dictionaryCount').innerText(),'5');
    assert.deepEqual(requests,[]);
    assert.deepEqual(voices,[]);
  }
  async function transcribe(tag,backend) {
    const observations=()=>page.evaluate(()=>Object.fromEntries(
      Object.entries(localStorage).filter(([k])=>k.startsWith('tinyasr.observed.'))
    ));
    const before=quality && await observations();
    const file = resolve(samples,tag+'.wav');
    await access(file);
    await page.locator('#backend').selectOption(backend);
    await page.locator('#audio').setInputFiles(file);
    await waitForResult(page);
    assert.equal(await page.locator('#notice').isVisible(),false,tag+' '+await page.locator('#notice').textContent());
    const device = await page.locator('#engine').textContent();
    if (backend === 'auto') assert.equal(device,'WebGPU',tag);
    else assert.equal(device,'CPU · WASM',tag);
    const transcript=async ()=>(await page.locator('#text p bdi').allTextContents()).join(' ');
    const text=await transcript();
    let improved;
    if (quality) {
      assert.ok(text.trim(),tag);
      const after=await observations();
      const key='tinyasr.observed.'+tag;
      const other=data=>Object.fromEntries(Object.entries(data).filter(([k])=>k!==key));
      assert.deepEqual(other(after),other(before),tag+' changed another language');
      if (after[key]) assert.ok(JSON.parse(after[key]).entries.length<=MAX_SAVED_WORDS,tag);
      const words=page.locator('#text i');
      await words.nth(Math.floor(await words.count()/2)).click({modifiers:['Alt']});
      await page.locator('#wordDialog[open] #wordChoices[aria-busy=false]').waitFor({state:'attached',timeout:15000});
      const labels=await page.locator('#wordChoices button').allTextContents();
      const replies=await page.evaluate(()=>window.lookup.splice(0));
      if (labels.length<4 || replies.length) assert.deepEqual(replies,['alternatives'],tag+' '+device);
      assert.ok(labels.length<=4 && labels.every(s=>s.trim().length && s.length<=96),tag);
      assert.equal(new Set(labels).size,labels.length,tag);
      await page.keyboard.press('Escape');
      assert.equal(await transcript(),text,tag);
      assert.deepEqual(await observations(),after,tag+' learned a preview');
      await page.locator('#improve').click();
      await page.locator('#improve[data-mode=undo], #notice:not([hidden])').first().waitFor();
      assert.equal(await page.locator('#notice').isVisible(),false,tag);
      assert.equal(await page.locator('#engine').textContent(),device,tag);
      improved=await transcript();
      assert.ok(improved.trim(),tag);
      await page.locator('#improve').click();
      assert.equal(await transcript(),text,tag);
      assert.deepEqual(await observations(),after,tag+' double-counted improvement');
    }
    await page.locator('#again').click();
    return quality?{text,improved}:text;
  }
  for (const {model,codes} of models) {
    const before = requests.length;
    const expected = [model.url];
    for (const tag of codes) {
      await page.locator('#language').selectOption(tag);
      const text = await transcribe(tag,'auto');
      const cpu = await transcribe(tag,'cpu');
      console.log(JSON.stringify({tag,text,cpu}));
      assert.deepEqual(cpu,text,tag);
      const rank=rankModelFor(tag);
      if (rank) expected.push(rank.url);
      assert.deepEqual(requests.slice(before).sort(),expected.slice().sort(),tag);
      assert.deepEqual([...voices].sort(),[...voiceUrls].sort(),tag);
      assert.deepEqual(faults,[]);
    }
  }
  const stored = await page.evaluate(async () => {
    const {modelState,languages,modelFor} = await import('./transcriber.js');
    const names = new Set();
    for (const code of languages) if (await modelState(code)==='saved') names.add(modelFor(code).name);
    return [...names].sort();
  });
  assert.deepEqual(stored,models.slice(-4).map(m=>m.model.name).sort());
  console.error(requests.length,'verified model downloads. CPU/WebGPU parity and retention OK.');
} finally {
  await browser.close();
  server.close();
}
