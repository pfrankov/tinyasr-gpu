// End-to-end checks against the actual WASM artifact. Audio is only read.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from '../scripts/serve.mjs';
import { spec, voiceUrls, stubAppModels, stubAuxiliary, offlineAfterDownload, waitForResult } from './pinned.mjs';
const model = spec('ru');

const EXPECTED = 'Стоит уделить полчаса и прогуляться по необычной деревне.';
const { server, url } = await serve();
const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL, args:['--mute-audio']});
const faults = [];
const workerSource = await readFile('dist/worker.js','utf8');
const hardware = process.env.REQUIRE_WEBGPU === '1';

async function open({standalone=false, patch='', locale='ru-RU'}={}) {
  const page = await browser.newPage({ locale, acceptDownloads: true });
  const auxiliary = await stubAuxiliary(page,locale.startsWith('ru')?'ru':'en');
  page.setDefaultTimeout(45000);
  page.on('pageerror', e => faults.push(e.message));
  page.on('request', req => {
    const uri = req.url();
    if (!(uri === model.url || voiceUrls.includes(uri) || auxiliary.includes(uri) || uri.startsWith('file:') || uri.startsWith('blob:') || (!standalone && uri.startsWith(url))) || req.method() !== 'GET') {
      faults.push(`Unexpected request: ${req.method()} ${uri.slice(0, 100)}`);
    }
  });
  if (patch) {
    // Only our fixture worker gets a modified environment. The binary, real
    // model, decoder, automatic backend selection and UI are unchanged.
    await page.route(url+'worker.js', route => route.fulfill({
      contentType:'text/javascript', body: patch+'\n'+workerSource
    }));
  }
  await stubAppModels(page, model);
  await page.goto(standalone ? pathToFileURL(resolve('target/instant-voice-to-text.html')).href : url);
  if (standalone) await offlineAfterDownload(page, model);
  return page;
}

async function done(page) {
  await waitForResult(page);
  assert.equal(await page.locator('#notice').isVisible(), false,
    await page.locator('#notice').textContent());
  assert.match(await page.locator('#status').textContent(),/^Готово/);
  return page.locator('#engine').textContent();
}

async function save(page, name, text) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
  assert.equal(file.suggestedFilename(), name);
  assert.equal(await readFile(await file.path(),'utf8'),text+'\n');
}

async function example(options, expectedDevice) {
  const page=await open(options);
  try {
    await page.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
    const engine=await done(page);
    if (expectedDevice) assert.match(engine,expectedDevice);
    assert.deepEqual(await page.locator('#text p span').allTextContents(),[EXPECTED]);
    assert.equal(await page.locator('.actions [role=switch]').count(),0);
    assert.ok(await page.locator('#text .stamp').isVisible());
    await save(page,'ru.txt','[00:00] '+EXPECTED);
    console.log(options.standalone?'Offline HTML':'Web app',engine);
    return engine;
  } finally {await page.close();}
}

async function repeated(page, backend, count, warm = false, beam = 1) {
  await page.evaluate(() => {
    if (document.getElementById('fixture')) return;
    const fixture = document.createElement('input');
    fixture.type='file'; fixture.id='fixture'; fixture.hidden=true; document.body.append(fixture);
  });
  await page.locator('#fixture').setInputFiles('tests/fixtures/ru.wav');
  return page.evaluate(async ({backend,count,warm,beam})=>{
    const {Transcriber,prepareModel}=await import('./transcriber.js');
    const model=new Transcriber({backend,cpuWorkers:2});
    try {
      if (warm) {
        await prepareModel('ru');
        if (!await model.warmup()) throw Error('Expected a cached speech model');
      }
      // Repeat the repository's mono PCM16 fixture without changing its rate.
      const wave = new Uint8Array(await document.getElementById('fixture').files[0].arrayBuffer());
      const header = wave.slice(0,44);
      const view = new DataView(header.buffer);
      const size = count*(wave.length-44);
      view.setUint32(4,36+size,true);
      view.setUint32(40,size,true);
      const file = new Blob([header,...Array(count).fill(wave.subarray(44))],{type:'audio/wav'});
      const request=beam!==1 ? {beam,wordScores:true,dictionary:['Марина Лосева'],
        replacements:[{from:'полчаса',to:'тридцать минут'}]} : {};
      const result = await model.transcribe(file,request);
      if (backend==='auto' && count===25) result.repeat = await model.transcribe(file,request);
      return result;
    } finally {model.close();}
  },{backend,count,warm,beam});
}

// An automatic selection must not fill the large GPU queue on a CPU-only
// device while blocked on the speech file. Demand includes the first window.
async function cpuReadAhead() {
  const page=await open({patch:`
    Object.defineProperties(navigator,{
      gpu:{value:undefined},hardwareConcurrency:{value:16},deviceMemory:{value:8}
    });
  `});
  const gate=Promise.withResolvers();
  try {
    await page.route(model.url,async route=>{await gate.promise;await route.abort().catch(()=>{});});
    const request=page.waitForRequest(model.url);
    await page.evaluate(async()=>{
      const {Transcriber}=await import('./transcriber.js');
      const asr=new Transcriber({backend:'auto'});
      const controller=new AbortController();
      const file=await (await fetch('./example.opus')).blob();
      window.waves=0;
      const running=asr.transcribe(file,{signal:controller.signal,onWaveform(){waves++;}})
        .then(()=>'',error=>error.name).finally(()=>asr.close());
      window.stopReading=()=>{controller.abort();return running;};
    });
    await request;
    await page.waitForFunction(()=>waves>=17);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(()=>waves),17);
    const closed=page.workers().map(worker=>worker.waitForEvent('close',{timeout:5000}));
    assert.equal(await page.evaluate(()=>stopReading()),'AbortError');
    await Promise.all(closed);
    assert.equal(page.workers().length,0);
  } finally {
    gate.resolve();
    await page.unrouteAll({behavior:'wait'});
    await page.close();
  }
}

async function lossTest(inBatch=false, warm=false, beam=1) {
  const count=inBatch ? 25 : 7;
  const page=await open({patch:`
    const request = GPUAdapter.prototype.requestDevice;
    let device;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      device = await request.apply(this, args);
      return device;
    };
    let segment = null;
    const send = self.postMessage.bind(self);
    self.postMessage = (data, ...rest) => {
      send(data, ...rest);
      if (data.type === 'ready') segment = 0;
    };
    const pipeline=GPUComputePassEncoder.prototype.setPipeline;
    let searching=false;
    GPUComputePassEncoder.prototype.setPipeline=function(p) {
      if (p.label==='${beam!==1?'refine':'search'}') searching=true;
      return pipeline.call(this,p);
    };
    const submit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (...args) {
      submit.apply(this, args);
      // Lose the device before either a single readback or the token
      // readback for a whole batch. No output may be committed twice.
      if (segment !== null && (${inBatch} ? searching : ++segment === 2) && device) {
        device.destroy();
        device = null;
      }
    };
  `});
  try {
    const result = await repeated(page,'auto',count,warm,beam);
    const [first,...rest]=result.segments;
    // A prepared GPU decoder handles even the opening window. Losing its
    // first token submission leaves that entire window for the CPU.
    assert.equal(first.backend,warm ? 'CPU' : 'WebGPU');
    assert.ok(rest.length && rest.every(s=>s.backend==='CPU'));
    assert.ok(result.fallback);
    assert.equal(Math.round(result.duration*16000),count*86400);
    let end=0;
    for (const s of result.segments) {
      assert.equal(s.start,end);
      end=s.end;
    }
    assert.equal(end,result.duration);
    // Punctuation depends on the surrounding speech. Compare identical audio
    // with an uninterrupted run, and independently count every spoken word.
    const uninterrupted = await repeated(page,'cpu',count,false,beam);
    const withoutBackend = ({ start, end, text }) => ({ start, end, text });
    assert.deepEqual(result.segments.map(withoutBackend),uninterrupted.segments.map(withoutBackend));
    const words = text => text.toLowerCase().match(/\p{L}+/gu);
    const expected=beam!==1?EXPECTED.replace('полчаса','тридцать минут'):EXPECTED;
    assert.deepEqual(words(result.text),Array(count).fill(words(expected)).flat());
    if (inBatch) {
      assert.equal(result.cpuWorkers,2);
      assert.equal(result.repeat.cpuWorkers,2);
      assert.equal(result.repeat.backend,'CPU');
      assert.deepEqual(result.repeat.segments,uninterrupted.segments);
      assert.deepEqual(result.segments.map(s=>s.words),uninterrupted.segments.map(s=>s.words));
      if (!warm) await assert.rejects(repeated(page,'webgpu',count),/GPU|[Dd]evice|[Bb]uffer|[Mm]ap/);
    }
    console.log('Lost GPU and resumed on CPU',result.duration,'seconds, beam',beam);
  } finally {await page.close();}
}

async function savePartial(page, name, rows) {
  const times = await page.locator('#text time:visible').allTextContents();
  assert.equal(times.length,rows.length);
  assert.equal(times[0],'00:00');
  await save(page,name,rows.map((line,i)=>`[${times[i]}] ${line}`).join('\n'));
}

async function partialExport() {
  const page = await open();
  try {
    const wav = await readFile('tests/fixtures/ru.wav');
    const data = Buffer.concat([wav.subarray(0,44), ...Array(9).fill(wav.subarray(44))]);
    data.writeUInt32LE(data.length-8,4);
    data.writeUInt32LE(data.length-44,40);
    await page.locator('#backend').selectOption('cpu');
    await page.locator('#audio').setInputFiles({name:'Встреча.wav',mimeType:'audio/wav',buffer:data});
    await page.locator('#text p').first().waitFor();
    await page.locator('#stop').click();
    await waitForResult(page);
    assert.equal(await page.locator('#status').textContent(),'Остановлено');
    assert.ok(await page.locator('#multiplier').isHidden());
    const rows = await page.locator('#text p span').allTextContents();
    assert.ok(rows.length && rows[0].startsWith('Стоит уделить полчаса'));
    await savePartial(page, 'Встреча-часть.txt', rows);
    // A partial transcript still supports spelling review. A full-file
    // second pass would silently transcribe beyond the user's stop point.
    await page.locator('#text p i').first().click({modifiers:['Alt']});
    await page.locator('#wordValue').fill('Следует');
    await page.locator('#saveWord').click();
    assert.ok(await page.locator('#improve').isHidden());
    assert.ok(await page.locator('#multiplier').isHidden());
    await savePartial(page,'Встреча-часть.txt',[rows[0].replace(/^Стоит/,'Следует'),...rows.slice(1)]);
    // A new drop also takes priority while there are visible words and ASR
    // is still running. No intermediate click on Stop or New file.
    await page.locator('#text').drop({files:{name:'long.wav',mimeType:'audio/wav',buffer:data}});
    await page.locator('#filename').filter({hasText:'long.wav'}).waitFor();
    await page.locator('#text p').first().waitFor();
    assert.ok(await page.locator('#stop').isVisible());
    await page.locator('#text p').first().drop({files:'tests/fixtures/ru.wav'});
    await page.locator('#filename').filter({hasText:'ru.wav'}).waitFor();
    await waitForResult(page);
    assert.equal(await page.locator('#text p span').textContent(),EXPECTED);
    assert.ok(await page.locator('#notice').isHidden());
    console.log('Partial TXT after cancellation passed');
  } finally {await page.close();}
}

// A browser outside the two UI locales should also select the English
// recognizer for a user's own recording, even when the demo is never opened.
async function englishDrop() {
  const page = await open({locale:'de-DE'});
  try {
    const clips = [];
    page.on('request',req => { if (req.url().endsWith('.opus')) clips.push(req.url()); });
    await page.locator('#backend').selectOption('cpu');
    await page.locator('#audio').setInputFiles({name:'empty.opus',mimeType:'audio/ogg',buffer:Buffer.alloc(0)});
    assert.match(await page.locator('#problem').textContent(),/non-empty audio file/);
    const audio = await readFile('web/example-en.opus');
    await page.locator('header').drop({files:{name:'Book.opus',mimeType:'audio/ogg',buffer:audio}});
    await page.locator('#text p').first().waitFor();
    await page.locator('#stop').click();
    await waitForResult(page);
    assert.equal(await page.locator('#status').textContent(),'Stopped');
    assert.equal(await page.locator('#text').getAttribute('lang'),'en');
    assert.match(await page.locator('#statistics').textContent(),/You can save/);
    const rows = await page.locator('#text p span').allTextContents();
    assert.match(rows[0],/It was a wonderful night/i);
    await savePartial(page,'Book-partial.txt',rows);
    assert.deepEqual(clips,[]);
    console.log('English local drop, empty input and partial export without sample download passed');
  } finally {await page.close();}
}

async function invalidAndCancel() {
  const page=await open();
  try {
    await page.locator('#audio').setInputFiles({name:'bad.wav',mimeType:'audio/wav',buffer:Buffer.alloc(48)});
    await page.locator('#notice').waitFor();
    assert.equal(await page.locator('#save').isDisabled(),true);
    await page.locator('#again').click();
    await page.locator('#backend').selectOption('cpu');
    await page.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
    await page.locator('#stop').click();
    await waitForResult(page);
    assert.equal(await page.locator('#status').textContent(),'Остановлено');
    assert.ok(await page.locator('#multiplier').isHidden());
    await page.locator('#again').click();
    await page.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
    assert.match(await done(page),/^CPU · WASM/);
    assert.equal(await page.locator('#text p span').textContent(),EXPECTED);
    console.log('Invalid audio, cancellation, restart and explicit CPU passed');
  } finally {await page.close();}
}

try {
  const engine=await example({},hardware?/^WebGPU$/:null);
  await cpuReadAhead();
  await example({patch:"Object.defineProperty(navigator,'gpu',{value:undefined});"},/^CPU · WebGPU/);
  await example({patch:"Object.defineProperty(navigator,'gpu',{value:{requestAdapter:async()=>null}});"},/^CPU · WebGPU/);
  // A stuck request has a 30s deadline. Advance that timer in this fixture.
  await example({patch:`
    const schedule = self.setTimeout.bind(self);
    self.setTimeout = (callback, ms, ...rest) => schedule(callback,ms === 30000 ? 25 : ms,...rest);
    Object.defineProperty(navigator,'gpu',{value:{requestAdapter:()=>new Promise(()=>{})}});
  `},/^CPU · WebGPU/);
  if (engine==='WebGPU') {
    await example({patch:"GPUAdapter.prototype.requestDevice = async () => { throw Error('device denied'); };"},/^CPU · WebGPU/);
    await lossTest();
    await lossTest(true);
    await lossTest(true,true);
    await lossTest(true,true,4);
    await lossTest(true,true,5);
  }
  await invalidAndCancel();
  await partialExport();
  await englishDrop();
  if(process.argv.includes('--standalone')) await example({standalone:true},hardware?/^WebGPU$/:null);
  assert.deepEqual(faults,[]);
} finally {
  await browser.close();
  server.close();
}
