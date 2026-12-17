// Exercise model lifecycle through the UI and verify the network boundary.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { archive, reply, spec, stubAppModels, voiceUrls } from './pinned.mjs';

const { server, url } = await serve();
const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL, args:['--mute-audio']});
const ru = spec('ru');
const failures = [];

async function open(blocked = false) {
  const page = await browser.newPage({ locale:'ru-RU' });
  page.setDefaultTimeout(45000);
  const traffic = [];
  page.on('pageerror', e => failures.push(e.message));
  page.on('request', req => {
    if (req.method() !== 'GET' || req.postData() !== null) failures.push('Unexpected outbound data');
    if (req.url().startsWith(url) || req.url().startsWith('blob:')) return;
    if (req.headers().referer || req.headers().cookie) failures.push('Unexpected identifying header');
    traffic.push(req.url());
  });
  if (blocked) {
    await page.addInitScript(() => Object.defineProperty(window,'indexedDB',{
      get() {throw new DOMException('Storage disabled','SecurityError');}
    }));
  }
  await page.goto(url);
  await page.locator('#prepare').waitFor();
  return {page, traffic};
}

async function state(page, code='ru') {
  return page.evaluate(async code => (await import('./transcriber.js')).modelState(code),code);
}

try {
  const { page, traffic } = await open();
  const select = code => page.locator('#language').selectOption(code);
  const prepare = page.locator('#prepare');
  await select('ja');
  assert.equal(await page.locator('#example').isVisible(),false);
  await select('de');
  await select('ru');
  await page.locator('#audio').setInputFiles({name:'not-audio.wav',mimeType:'audio/wav',buffer:Buffer.alloc(10)});
  await page.locator('#notice').waitFor();
  await page.locator('#again').click();
  assert.deepEqual(traffic,[]);

  // An offline first attempt must fail clearly, and remain retryable.
  await page.route(ru.url, route => route.abort('internetdisconnected'));
  await prepare.click();
  await page.locator('#problem').waitFor();
  assert.match(await page.locator('#problem').textContent(),/интернет/);
  assert.equal(await state(page),'missing');
  await page.unroute(ru.url);

  // Reject even a same-length archive with a single modified byte.
  const damaged = Buffer.from(await archive(ru));
  damaged[damaged.length-1] ^= 1;
  await page.route(ru.url, route => reply(route, damaged));
  await prepare.click();
  await page.getByText(/Модель повреждена/).waitFor();
  assert.equal(await state(page),'missing');
  await page.unroute(ru.url);

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(ru.url, async route => {await gate; await route.abort().catch(()=>{});});
  await Promise.all([page.waitForRequest(ru.url), prepare.click()]);
  await page.getByText('Отменить',{exact:true}).click();
  release();
  await page.getByText('Скачать заранее',{exact:true}).waitFor();
  assert.equal(await state(page),'missing');
  await page.unroute(ru.url);

  await stubAppModels(page,ru);
  await prepare.click();
  await page.getByText('Модели в кеше браузера',{exact:true}).waitFor();
  const count = traffic.length;
  assert.equal(count,6);
  await select('uk');
  assert.equal(await state(page,'uk'),'saved');
  await select('en');
  assert.equal(await state(page,'en'),'saved');
  assert.equal(await state(page,'fr'),'missing');
  await page.reload();
  assert.equal(await state(page),'saved');
  await select('uk');
  await page.locator('summary').click();
  await page.locator('#forget').click();
  await prepare.waitFor();
  assert.equal(await state(page),'missing');
  assert.deepEqual(traffic.slice().sort(),[...Array(4).fill(ru.url),...voiceUrls].sort());

  // Evict a corrupt existing entry, never initialize the worker with it.
  await select('ru');
  await prepare.click();
  await page.getByText('Модели в кеше браузера',{exact:true}).waitFor();
  await page.evaluate(key => new Promise((ok,fail) => {
    const request = indexedDB.open('tinyasr-models');
    request.onsuccess = () => {
      const db=request.result;
      const tx=db.transaction('weights','readwrite');
      tx.objectStore('weights').put(new Uint8Array(16),key);
      tx.oncomplete=()=>{db.close();ok();};
      tx.onabort=()=>fail(tx.error);
    };
  }),ru.gzipSha256);
  await page.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
  await page.locator('#notice').waitFor();
  assert.match(await page.locator('#notice').textContent(),/повреждена/);
  assert.equal(await state(page),'missing');
  assert.equal(traffic.length,count+1);
  await page.close();

  const { page: limited, traffic: limitedTraffic } = await open(true);
  await stubAppModels(limited,ru);
  await limited.locator('#prepare').click();
  await limited.getByText(/до закрытия страницы/).waitFor();
  assert.equal(await state(limited,'uk'),'session');
  await limited.unroute(ru.url);
  for (const link of voiceUrls) await limited.unroute(link);
  await limited.context().setOffline(true);
  await limited.locator('#backend').selectOption('cpu');
  await limited.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
  await limited.locator('#again').waitFor();
  assert.match(await limited.locator('#text').textContent(),/Стоит уделить полчаса/,await limited.locator('#notice').textContent());
  assert.deepEqual(limitedTraffic.sort(),[ru.url,...voiceUrls].sort());
  assert.deepEqual(failures,[]);
  console.log('No eager requests, failed download, cancellation, both corruption checks, shared cache, removal, and session-only storage passed.');
} finally {
  await browser.close();
  server.close();
}
