// Exercise the real Pages assets and decoder. Only the model request is
// intercepted, to check the localized offline error without any external I/O.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { spec } from './pinned.mjs';
import { silentMedia } from './silent.mjs';

const { server,url } = await serve(0,{prefix:'/tinyasr-gpu/'});
let browser;

async function check(locale, language) {
  const en = language === 'en';
  const page = await browser.newPage({locale, reducedMotion:'reduce'});
  const local = [], errors = [];
  const model = spec(language);
  let attempts = 0;
  const el = id => page.locator('#'+id);
  await page.addInitScript(silentMedia);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',res=>{ if (!res.ok()) errors.push(res.status()+' '+res.url()); });
  await page.route('**/*',route=>{
    const addr=route.request().url();
    if (addr.startsWith('blob:') || addr.startsWith('data:')) return route.continue();
    if (addr === model.url) {
      attempts++;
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
  assert.equal(await el('bookTitle').textContent(), en?'White Nights':'Белые ночи');
  assert.equal(await page.locator('.metadata').textContent(), en?'1 hour · 2.49 MB':'1 час · 2,43 МБ');
  assert.equal(await el('speed').locator('option').first().textContent(), en?'0.5×':'0,5×');
  assert.equal(await el('play').getAttribute('aria-label'), en?'Play':'Воспроизвести');
  assert.equal(await el('query').getAttribute('placeholder'), en?'Find in transcript':'Найти в тексте');
  assert.equal(await el('browse').innerText(), en?'Choose file':'Выбрать файл');
  assert.ok(await el('diarize').isHidden());
  assert.match(await el('speakerInfo').textContent(),en ? /Hugging Face \(29\.8 MB\)/ : /Hugging Face \(29,8 МБ\)/);
  assert.match(await el('credits').textContent(),en?/Constance Garnett/:/Валерий Яковлев/);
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
  assert.equal(await el('bookTitle').textContent(), en?'Белые ночи':'White Nights');
  assert.match(await el('bookLink').getAttribute('href'), en?/librivox.org\/557$/:/white-nights-other-stories/);
  assert.equal(await page.locator('html').getAttribute('lang'),language);
  await el('language').selectOption('ja');
  assert.ok(await el('example').isHidden());
  assert.ok(await el('credits').evaluate(el=>el.hidden));
  await el('language').selectOption(language);
  assert.ok(!local.some(name=>name.endsWith('.opus') || name.endsWith('.wasm')));
  await el('audio').setInputFiles({name:'broken.wav',mimeType:'audio/wav',buffer:Buffer.alloc(48)});
  await el('notice').waitFor();
  assert.match(await el('notice').textContent(),en?/Could not read the audio/:/Не удалось прочитать аудио/);
  assert.ok(await el('multiplier').isHidden());
  assert.ok(local.includes('worker.js') && local.includes('tinyasr_bg.wasm'));
  const checked=await page.evaluate(async()=>{
    const {prepareRuntime}=await import('./resource.js');
    return [(await prepareRuntime()).wasm instanceof WebAssembly.Module,previewOnly.starts];
  });
  assert.deepEqual(checked,[true,0]);
  await el('again').click();

  assert.equal(attempts,0);
  const file = en?'example-en.opus':'example.opus';
  const response = page.waitForResponse(url+file);
  await el('example').click();
  assert.equal((await (await response).body()).length,en?2487574:2432266);
  await el('notice').waitFor();
  assert.match(await el('notice').textContent(),en?/internet connection/:/подключение к интернету/);
  assert.equal(attempts,1);
  assert.equal(await el('filename').textContent(),en?'White Nights.opus':'Белые ночи.opus');
  assert.deepEqual(local.filter(name=>name.endsWith('.opus')),[file]);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log(locale,language,file,'project path, translated controls, lazy assets and WASM passed.');
}

try {
  browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
  await check('en-US','en');
  await check('ru-RU','ru');
  await check('fr-FR','en');
} finally { await browser?.close(); server.close(); }
