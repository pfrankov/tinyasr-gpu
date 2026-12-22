// Exercise the window-level drag target with actual local files, including
// nested elements, attempts during processing and reuse after recognition.
import { chromium, webkit, firefox } from 'playwright';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { spec, reply, archive, stubSpeakers, stubAuxiliary, voiceUrls, waitForResult } from './pinned.mjs';
import { silentMedia } from './silent.mjs';
import { rankModelFor } from '../web/rank-models.js';

const kind = ({ chromium, webkit, firefox })[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(kind===chromium ? {channel:process.env.CHROME_CHANNEL,args:['--mute-audio']} : {});
const {server,url} = await serve();
const failures = [];
try {
  const model = spec('ru');
  const page = await browser.newPage({ locale:'ru-RU', reducedMotion:'no-preference' });
  const payload = await readFile('tests/fixtures/ru.wav');
  const wav = name => ({ name, mimeType:'audio/wav', buffer:payload });
  await page.clock.install();
  await page.addInitScript(silentMedia);
  page.on('pageerror', e=>failures.push(e.message));
  let requests = 0;
  const permit = Promise.withResolvers();
  await stubSpeakers(page);
  const auxiliary = await stubAuxiliary(page,'ru');
  await page.route(model.url, async route => {
    requests++;
    await permit.promise;
    await reply(route, await archive(model)).catch(e=>{
      if (!route.request().failure()) throw e;
    });
  });
  await page.goto(process.env.STANDALONE ? pathToFileURL(resolve('target/instant-voice-to-text.html')).href : url);
  const at = s => page.locator(s);
  const drop = (s, files) => at(s).drop({ files });
  const cue = at('.drag-cue');
  await at('#prepare').waitFor();
  assert.match(await at('#hint').innerText(),/Перетащите аудио или видео в любое место страницы/);
  await drop('#title', [wav('one.wav'),wav('two.wav')]);
  assert.ok(await at('#problem').isVisible());
  assert.equal(requests,0);
  const dt = await page.evaluateHandle(()=>{
    const data = new DataTransfer();
    data.items.add(new File(['local'], 'voice.wav', { type:'audio/wav' }));
    return data;
  });
  const downloads = [model.url,rankModelFor('ru').url].map(url=>page.waitForRequest(url));
  await Promise.all([...downloads,at('.brand').dispatchEvent('dragenter',{dataTransfer:dt})]);
  await at('#language').dispatchEvent('dragenter',{dataTransfer:dt});
  await at('.brand').dispatchEvent('dragleave',{dataTransfer:dt});
  assert.ok(await cue.isVisible());
  assert.equal(await cue.locator('[data-text=privacy]').innerText(),await at('#privacy').innerText());
  // Stay inside the window until drop. Leaving it entirely intentionally
  // cancels the transfer, which tests/preload.mjs checks separately.
  await dt.dispose();
  assert.equal(requests,1);
  await drop('.brand', wav('окно.wav'));
  assert.ok(await cue.isHidden());
  await at('#transfer').waitFor();
  assert.ok(await at('#localProcessing').isVisible() && await at('#engine').isHidden());
  assert.match(await at('#phase').innerText(),/Скачиваем модель/);
  assert.equal(await at('#filename').textContent(),'окно.wav');
  await drop('#filename', wav('замена.wav'));
  await at('#filename').filter({hasText:'замена.wav'}).waitFor();
  assert.equal(await at('#filename').textContent(),'замена.wav');
  permit.resolve();
  await waitForResult(page, { timeout:120000 });
  assert.equal(await at('#filename').textContent(),'замена.wav');
  const text = await at('#text p span').textContent();
  assert.match(text,/необычной деревне/);
  const src = await at('#player').getAttribute('src');
  const next = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['new'], 'another.wav', {type:'audio/wav'}));
    return data;
  });
  await at('#text').dispatchEvent('dragenter',{dataTransfer:next});
  assert.match(await at('#dropMessage').textContent(), /заменит.+русский/);
  await at('#text').dispatchEvent('dragleave',{dataTransfer:next});
  await next.dispose();
  await drop('#text', wav('на текст.wav'));
  await waitForResult(page);
  assert.equal(await at('#filename').textContent(),'на текст.wav');
  assert.equal(await at('#text p span').textContent(),text);
  assert.ok(await page.evaluate(url=>previewOnly.revoked.includes(url),src));
  const keep = await at('#player').getAttribute('src');
  const previousRate = await at('#factor').textContent();
  assert.match(previousRate,/×$/);
  // Block the worker's first actual read. A drop must give immediate feedback,
  // even before the browser knows whether it can open the new recording.
  await page.evaluate(() => {
    const slice = File.prototype.slice;
    const gate = Promise.withResolvers();
    window.restoreRead = () => { File.prototype.slice = slice; gate.resolve(); };
    File.prototype.slice = function(...args) {
      const part = slice.apply(this,args);
      if (this.name === 'slow.wav' || this.name === 'unknown.bin') {
        const read = part.arrayBuffer.bind(part);
        part.arrayBuffer = () => gate.promise.then(read);
      }
      return part;
    };
  });
  await drop('#query', wav('slow.wav'));
  await at('#result.replacing #filename').waitFor();
  assert.equal(await at('#filename').innerText(),'slow.wav');
  assert.ok(await at('#localProcessing').isVisible());
  assert.match(await at('#phase').innerText(),/Читаем запись/);
  assert.ok(await at('#stop').isVisible() && await at('#save').isHidden());
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(()=>previewOnly.starts),0);
  await at('#stop').click();
  await waitForResult(page);
  // A file with no MIME information needs a header probe before its worker
  // starts. Stop must still work without waiting for a stalled read.
  await drop('#text', {...wav('unknown.bin'), mimeType:'application/octet-stream'});
  await at('#result.replacing #filename').waitFor();
  await at('#stop').click();
  await waitForResult(page,{timeout:3000});
  await page.evaluate(()=>window.restoreRead());
  assert.equal(await at('#filename').textContent(),'на текст.wav');
  assert.equal(await at('#player').getAttribute('src'),keep);
  await drop('#text', {name:'bad.wav',mimeType:'audio/wav',buffer:Buffer.from('broken wave')});
  await waitForResult(page);
  assert.match(await at('#notice').textContent(), /Предыдущая расшифровка сохранена/);
  assert.equal(await at('#filename').textContent(),'на текст.wav');
  assert.equal(await at('#player').getAttribute('src'),keep);
  assert.equal(await at('#factor').textContent(),previousRate);
  assert.equal(await at('#text p span').textContent(),text);
  assert.ok(await at('#save').isEnabled());
  await drop('#timeline', { name:'empty.wav', mimeType:'audio/wav', buffer:Buffer.alloc(0) });
  assert.ok(await at('#notice').isVisible());
  assert.equal(await at('#text p span').textContent(),text);
  // Dispatch in one turn so both later drops see the same pending abort.
  await page.evaluate(async () => {
    const recording = await (await fetch(document.getElementById('player').src)).blob();
    for (const name of ['first.wav','second.wav','last.wav']) {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([recording],name,{type:'audio/wav'}));
      window.dispatchEvent(new DragEvent('drop',{dataTransfer,cancelable:true}));
    }
  });
  await at('#filename').filter({hasText:'last.wav'}).waitFor();
  await waitForResult(page);
  assert.equal(await at('#filename').textContent(),'last.wav');
  assert.equal(await at('#text p span').textContent(),text);
  assert.ok(await at('#notice').isHidden());
  // Interrupt Improve before a short recording can finish on a fast GPU.
  await page.evaluate(async()=>{
    const recording=await (await fetch(document.getElementById('player').src)).blob();
    const dataTransfer=new DataTransfer();
    dataTransfer.items.add(new File([recording],'replacement.wav',{type:'audio/wav'}));
    document.getElementById('improve').click();
    if (document.getElementById('stop').hidden) throw Error('Second pass did not start');
    window.dispatchEvent(new DragEvent('drop',{dataTransfer,cancelable:true}));
  });
  await at('#filename').filter({hasText:'replacement.wav'}).waitFor();
  await waitForResult(page);
  assert.equal(await at('#text p span').textContent(),text);
  assert.equal(await at('#improve').getAttribute('data-mode'),'improve');
  assert.ok(await at('#notice').isHidden());
  await at('#again').click();
  await drop('footer', wav('подвал.wav'));
  await waitForResult(page);
  assert.equal(await at('#filename').textContent(),'подвал.wav');
  assert.equal(await at('#text p span').textContent(),text);
  // Reusing a warm engine resets the idle deadline. Releasing it later
  // must preserve the player, text, model cache and offline restart.
  const workers = page.workers();
  assert.equal(workers.length,2,'only the ASR and speaker engines stay warm');
  await page.clock.fastForward(31000);
  await drop('#text', wav('повтор.wav'));
  await waitForResult(page);
  const retained = await at('#player').getAttribute('src');
  await page.clock.fastForward(31000);
  assert.deepEqual(page.workers(),workers);
  await Promise.all([...workers.map(w=>w.waitForEvent('close',{timeout:5000})),page.clock.fastForward(31000)]);
  assert.equal(page.workers().length,0);
  assert.equal(await at('#player').getAttribute('src'),retained);
  assert.equal(await at('#text p span').textContent(),text);
  assert.ok(await at('#save').isEnabled());
  await page.unroute(model.url);
  for (const link of [...voiceUrls,...auxiliary]) await page.unroute(link);
  await page.context().setOffline(true);
  // Improve after eviction reopens only speech from the browser cache.
  await at('#improve').click();
  await at('#improve[data-mode=undo]').waitFor();
  assert.equal(await at('#player').getAttribute('src'),retained);
  const refined=page.workers();
  assert.equal(refined.length,1);
  await at('#improve').click();
  await Promise.all([refined[0].waitForEvent('close',{timeout:5000}),page.clock.fastForward(61000)]);
  assert.equal(page.workers().length,0);
  assert.equal(await at('#text p span').textContent(),text);
  // Two word editors can share a single slow cache load. Dismissing the
  // first must not leave an earlier idle timeout for the second one.
  await page.evaluate(()=>{
    const later=window.setTimeout, clear=window.clearTimeout;
    const timers=window.reviewTimers=new Set();
    window.setTimeout=(callback,ms,...args)=>{
      const id=later(callback,ms,...args);
      if (ms===60000) timers.add(id);
      return id;
    };
    window.clearTimeout=id=>{timers.delete(id);clear(id);};
    window.Worker=class extends Worker {
      postMessage(message,transfer) {
        if (message.type==='warmup' && !window.resumeModel) {
          window.resumeModel=()=>super.postMessage(message,transfer);
          return;
        }
        return super.postMessage(message,transfer);
      }
    };
  });
  const openWord=i=>at('#text i').nth(i).click({modifiers:['Alt']});
  await openWord(0);
  await page.waitForFunction(()=>Boolean(window.resumeModel),null,{timeout:6000});
  await page.keyboard.press('Escape');
  await openWord(1);
  await page.evaluate(()=>window.resumeModel());
  await at('#wordDialog[open] #wordChoices[aria-busy=false]').waitFor({state:'attached'});
  assert.equal(await at('#wordValue').inputValue(),'уделить');
  assert.equal(await page.evaluate(()=>window.reviewTimers.size),1);
  await page.keyboard.press('Escape');
  const speech=page.workers();
  assert.equal(speech.length,1);
  await Promise.all([speech[0].waitForEvent('close',{timeout:5000}),page.clock.fastForward(61000)]);
  assert.equal(page.workers().length,0);
  assert.equal(await at('#player').getAttribute('src'),retained);
  await drop('#text', wav('офлайн.wav'));
  await waitForResult(page);
  assert.equal(await at('#filename').textContent(),'офлайн.wav');
  assert.equal(await at('#text p span').textContent(),text);
  assert.equal(page.workers().length,2);
  assert.equal(requests,1,'a replacement file must reuse the download started on entry');
  assert.equal(await page.evaluate(()=>previewOnly.starts),0);
  const active = page.workers();
  const source = await at('#player').getAttribute('src');
  await Promise.all([...active.map(w=>w.waitForEvent('close',{timeout:5000})),at('#home svg').click()]);
  await at('#browse').waitFor();
  assert.equal(page.workers().length,0);
  assert.ok(await page.evaluate(url=>previewOnly.revoked.includes(url),source));
  assert.equal(await at('#text p').count(),0);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'browse');
  assert.deepEqual(failures,[]);
  console.log(browser.version(),'Active replacement, slow input, recovery, idle release, offline restart and logo cleanup passed.');
} finally {
  await browser.close();
  server.close();
}
