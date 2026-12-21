// Exercise the real Pages assets and decoder. Intercept model requests
// to check localized errors without any external I/O.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { ruDemo, spec, voiceUrls } from './pinned.mjs';
import { rankModelFor } from '../web/rank-models.js';
import { examples } from '../web/examples.js';
import { checkPreload } from './preload.mjs';
import { checkMicrophone } from './microphone-controls.mjs';
import { checkLiveTranscript } from './live-transcript.mjs';
import { silentMedia } from './silent.mjs';

const { server,url } = await serve(0,{prefix:'/tinyasr-gpu/'});
let browser;

async function check(locale, language) {
  const en = language === 'en';
  const page = await browser.newPage({locale, reducedMotion:'reduce'});
  const local = [], errors = [];
  const model = spec(language);
  let attempts = 0, voices = 0, tables = 0;
  const el = id => page.locator('#'+id);
  await page.addInitScript(silentMedia);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',res=>{ if (!res.ok()) errors.push(res.status()+' '+res.url()); });
  await page.route('**/*',route=>{
    const addr=route.request().url();
    if (addr.startsWith('blob:') || addr.startsWith('data:')) return route.continue();
    if (voiceUrls.includes(addr)) {
      voices++;
      return route.abort('internetdisconnected');
    }
    if (addr === model.url) {
      attempts++;
      return route.abort('internetdisconnected');
    }
    if (addr === rankModelFor(language).url) {
      tables++;
      return route.abort('internetdisconnected');
    }
    if (!addr.startsWith(url)) {
      errors.push(addr);
      return route.abort();
    }
    local.push(addr.slice(url.length));
    return route.continue();
  });
  await page.goto(url);
  await el('prepare').waitFor();
  const preloaded = await page.locator('link[rel=modulepreload]').evaluateAll(links=>links.map(el=>el.href));
  assert.ok(preloaded.includes(url+'catalog.js') && preloaded.includes(url+'transcriber.js'));
  assert.ok(preloaded.every(src=>src.startsWith(url) && !src.endsWith('worker.js')));
  for (const src of preloaded) assert.equal(local.filter(path=>url+path===src).length,1,src);
  assert.match(await page.title(), /^Instant Voice to Text/);
  assert.equal((await page.locator('.brand').textContent()).trim(), 'Instant Voice to Text');
  assert.equal(await page.locator('[data-text=code]').getAttribute('href'),'https://github.com/pfrankov/tinyasr-gpu');
  assert.equal(await page.locator('html').getAttribute('lang'), language);
  assert.equal(await el('language').inputValue(), language);
  assert.equal(await page.locator('#language option').count(),94);
  assert.equal(await el('motion').count(),0);
  assert.equal(await page.locator('.tools [role=switch]').count(),0);
  for (const id of ['save','copy']) {
    assert.match(await el(id).getAttribute('aria-label'),en?/with timestamps/:/с таймкодами/);
  }
  assert.equal(await el('language').getAttribute('title'), en?'English':'Русский');
  assert.equal(await el('bookTitle').textContent(), en?'White Nights':ruDemo.title);
  assert.equal(await page.locator('.metadata').textContent(), en?'1 hour · 2.49 MB':'1 час · 2,44 МБ');
  assert.equal(await el('speed').locator('option').first().textContent(), en?'0.5×':'0,5×');
  assert.equal(await el('play').getAttribute('aria-label'), en?'Play':'Воспроизвести');
  assert.equal(await el('query').getAttribute('placeholder'), en?'Find in transcript':'Найти в тексте');
  assert.equal(await el('browse').innerText(), en?'Choose file':'Выбрать файл');
  assert.equal(await el('localPromise').innerText(),en?'Entirely in your browser':'Полностью локально');
  assert.match(await el('privacy').innerText(),en?/stay on your device/:/остаются на вашем устройстве/);
  assert.ok(await el('privacy').isVisible());
  for (const id of ['browse','record']) {
    assert.ok((await el(id).getAttribute('aria-describedby')).split(' ').includes('privacy'));
  }
  assert.equal(await el('record').getAttribute('aria-label'),en?'Record with microphone':'Записать с микрофона');
  assert.ok(await el('recorder').isHidden());
  assert.ok(await el('saveRecording').isHidden());
  assert.equal(await el('diarize').count(),0);
  const accept = (await el('audio').getAttribute('accept')).split(',');
  for (const type of ['.mp4','.mov','video/mp4','video/quicktime']) assert.ok(accept.includes(type));
  assert.match(await el('formats').textContent(),/MP4, MOV/);
  assert.match(await el('hint').textContent(),en?/audio or video/:/аудио или видео/);
  assert.match(await el('speakerInfo').textContent(),en ? /Hugging Face \(29\.8 MB\)/ : /Hugging Face \(29,8 МБ\)/);
  assert.match(await el('credits').textContent(),en?/Constance Garnett/:/Гончарова.*tovarisch/);
  const labels = await page.evaluate(() => Array.from(document.querySelectorAll('[data-text],[data-label],[data-title]'))
    .flatMap(el=>[
      ...(el.dataset.text?[el.textContent]:[]),
      ...(el.dataset.label?[el.getAttribute('aria-label')]:[]),
      ...(el.dataset.title?[el.title]:[])
    ]));
  for (const value of labels) {
    assert.ok(value?.length);
    assert.doesNotMatch(value,en?/undefined|[а-яё]/i:/undefined/);
  }
  await el('language').selectOption(en?'ru':'en');
  assert.equal(await el('bookTitle').textContent(), en?ruDemo.title:'White Nights');
  assert.match(await el('bookLink').getAttribute('href'), en?/obyknovennaya-istorya-by-ivan-goncharov/:/white-nights-other-stories/);
  assert.match(await el('credits').textContent(), en?/Goncharov.*tovarisch/:/Констанс Гарнетт/);
  assert.equal(await page.locator('html').getAttribute('lang'),language);
  await el('language').selectOption('ja');
  assert.ok(await el('example').isHidden());
  assert.ok(await el('record').isEnabled());
  assert.ok(await el('credits').evaluate(el=>el.hidden));
  await el('language').selectOption(language);
  assert.ok(!local.some(name=>name.endsWith('.opus') || name.endsWith('.wasm')));
  await el('audio').setInputFiles({name:'broken.wav',mimeType:'audio/wav',buffer:Buffer.alloc(48)});
  await el('notice').waitFor();
  assert.match(await el('notice').textContent(),en?/Could not read the audio/:/Не удалось прочитать аудио/);
  assert.ok(await el('localProcessing').isVisible() && await el('engine').isHidden());
  assert.ok(await el('multiplier').isHidden());
  assert.ok(local.includes('worker.js') && local.includes('tinyasr_bg.wasm'));
  const checked=await page.evaluate(async()=>{
    const {prepareRuntime}=await import('./resource.js');
    return [(await prepareRuntime()).wasm instanceof WebAssembly.Module,previewOnly.starts];
  });
  assert.deepEqual(checked,[true,0]);
  await el('again').click();

  // A minimal movie clock with no sound track. No codec or model needed.
  const movie = Buffer.alloc(36);
  movie.writeUInt32BE(movie.length,0);
  movie.write('moov',4);
  movie.writeUInt32BE(28,8);
  movie.write('mvhd',12);
  movie.writeUInt32BE(1000,28);
  movie.writeUInt32BE(5400,32);
  await el('audio').setInputFiles({name:'silent.MOV',mimeType:'video/quicktime',buffer:movie});
  await el('notice').waitFor();
  assert.match(await el('notice').textContent(),en?/no audio track/:/нет звуковой дорожки/);
  await el('again').click();
  assert.equal(attempts,0);
  assert.equal(voices,0);
  assert.equal(tables,0);
  assert.ok(!local.some(path=>path.endsWith('.wer.json') || path==='wer-worker.js'));
  const file = en?'example-en.opus':'example.opus';
  const response = page.waitForResponse(url+file);
  await el('example').click();
  assert.equal((await (await response).body()).length,en?2487574:2441895);
  await el('notice').waitFor();
  assert.match(await el('notice').textContent(),en?/internet connection/:/подключение к интернету/);
  assert.equal(attempts,1);
  assert.equal(tables,1,'demos request the same language ranker as uploads');
  assert.ok(await el('wer').isHidden());
  assert.ok(await el('modelComparison').isHidden());
  assert.deepEqual(local.filter(path=>path.endsWith('.wer.json')),[examples[language].reference]);
  assert.equal(await el('filename').textContent(),en?'White Nights.opus':ruDemo.title+'.opus');
  assert.deepEqual(local.filter(name=>name.endsWith('.opus')),[file]);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log(locale,language,file,'project path, translated controls, lazy assets and WASM passed.');
}

try {
  browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio','--use-fake-device-for-media-stream']});
  await check('en-US','en');
  await check('ru-RU','ru');
  await check('fr-FR','en');
  await checkPreload(browser,url,process.argv.includes('--with-models'));
  await checkMicrophone(browser,url);
  await checkLiveTranscript(browser,url);
} finally { await browser?.close(); server.close(); }
