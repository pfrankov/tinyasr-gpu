// Automatic, shared-stream labeling, including a slow or broken voice download.
// The public-site mode has no request stubs and uses a fresh browser context.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { voiceModels } from '../web/voice-models.js';
import { serve } from '../scripts/serve.mjs';
import { silentMedia } from './silent.mjs';
import { spec, voiceWeights, reply, stubModel, waitForResult, offlineSearch } from './pinned.mjs';

const live = process.argv.includes('--public');
const standalone = process.argv.includes('--standalone');
const { server, url } = live
  ? { url: 'https://pfrankov.github.io/tinyasr-gpu/' }
  : standalone
    ? { url: pathToFileURL(resolve('target/instant-voice-to-text.html')).href }
    : await serve(0, { prefix: '/tinyasr-gpu/' });
const kind = { chromium, firefox, webkit }[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(
  kind === chromium ? { channel: process.env.CHROME_CHANNEL, args: ['--mute-audio'] } : {}
);
const models = new Map();
const issues = [];

async function verify(ru) {
  const page = await browser.newPage({
    locale: ru ? 'ru-RU' : 'en-US',
    reducedMotion: 'reduce',
    colorScheme: ru ? 'dark' : 'light',
    viewport: ru ? { width: 375, height: 812 } : { width: 1220, height: 800 }
  });
  page.setDefaultTimeout(45000);
  const el = id => page.locator('#' + id);
  const speakerTraffic = [];
  const asr = spec(ru ? 'ru' : 'en');
  let requests = 0;
  page.on('pageerror', e => issues.push(e.message));
  page.on('request', r => {
    if (r.method() !== 'GET') issues.push(r.method() + ' ' + new URL(r.url()).origin);
    if (voiceModels.some(m => r.url() === m.url)) speakerTraffic.push(r.url());
    if (r.url() === asr.url) requests++;
  });
  await page.addInitScript(silentMedia);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText(t) {
          window.copiedText = t;
        }
      }
    });
    window.jobs = [];
    window.asrStarts = 0;
    window.Worker = class extends Worker {
      postMessage(data, transfer) {
        // The packet reader also needs the recording language for cuts.
        // Only the recognizer owns both the source port and beam setting.
        const speech = data.port && data.language && data.size && data.beam;
        if (speech && data.wasm) window.asrStarts++;
        window.jobs.push(speech ? 'asr' : data.type);
        return super.postMessage(data, transfer);
      }
    };
  });
  let mode = 'normal';
  const gate = Promise.withResolvers();
  if (!live) {
    await offlineSearch(page, ru ? 'ru' : 'en');
    await stubModel(page, asr);
    for (const [addr, body] of models)
      await page.route(addr, async route => {
        if (mode === 'broken') return reply(route, body.subarray(1));
        if (mode === 'slow') {
          await gate.promise;
          return route.abort().catch(() => {});
        }
        return reply(route, body);
      });
  }
  const copy = async () => {
    await el('copy').click();
    await page.locator('#copy.copied').waitFor();
    return page.evaluate(() => window.copiedText);
  };
  const save = async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), el('save').click()]);
    return readFile(await file.path(), 'utf8');
  };
  const text = () =>
    el('text').evaluate(node =>
      Array.from(
        node.children,
        p =>
          p.querySelector('.speaker-name')?.nextElementSibling.textContent ?? p.lastElementChild.textContent
      ).join('')
    );
  const media = () => el('player').evaluate(p => [p.src, p.currentTime, p.paused, window.previewOnly.starts]);
  const check = () => page.evaluate(() => window.jobs.filter(t => t === 'asr').length);
  const checkPlacement = async (named, phone) => {
    const invalid = await page.locator('#text p').evaluateAll((rows, {named,phone}) => rows.findIndex(row => {
      const stamp = row.querySelector('time').getBoundingClientRect();
      const name = row.querySelector('.speaker-name')?.getBoundingClientRect();
      const text = row.querySelector('bdi').getBoundingClientRect();
      if (!!name !== named || !stamp.width || !text.width) return true;
      if (phone) return stamp.bottom > text.top + 1 || (name && name.right > stamp.left + 1);
      return stamp.right > text.left + 1 || (name && name.bottom > stamp.top + 1);
    }), {named,phone});
    assert.equal(invalid,-1,'A speaker name, timestamp or paragraph overlapped');
  };
  await page.goto(url);
  await el('prepare').waitFor();
  assert.equal(await el('diarize').count(), 0);
  assert.deepEqual(speakerTraffic, []);
  assert.equal(requests, 0);
  const monologue = () => el('audio').setInputFiles('tests/fixtures/ru.wav');
  const firstName = page.locator('#text .speaker-name').first();
  const speakerPane = () => firstName.click();
  const manage = page.locator('.tools [popovertarget="speakers"]');
  const speakerCount = async expected => {
    const trigger = page.getByRole('button', { name: expected, exact: true });
    assert.ok(await trigger.isVisible(), 'Missing speaker settings button: ' + expected);
    assert.equal((await manage.innerText()).trim(), expected);
  };
  const expected = '[00:00] Стоит уделить полчаса и прогуляться по необычной деревне.';
  let timing = '',
    before;
  if (ru) {
    await el('backend').selectOption('cpu');
    if (!live) {
      mode = 'slow';
      await monologue();
      await el('voiceWork').waitFor();
      assert.match(await el('voicePhase').textContent(), /Загружаем модели голосов/);
      assert.equal(await el('voiceShort').innerText(), 'Загрузка');
      assert.ok(await el('voiceShort').isVisible());
      assert.match(await el('status').textContent(), /^Текст готов/);
      assert.ok(await el('again').isVisible() && await el('again').isEnabled());
      assert.ok(await el('progress').isHidden() && await el('stop').isHidden());
      assert.ok(await manage.isHidden());
      const phone = page.viewportSize();
      for (const width of [1161,1220,1221]) {
        await page.setViewportSize({width,height:800});
        const inset = await page.locator('.tools').evaluate(bar => {
          const edge = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
          return edge - bar.querySelector('#save').getBoundingClientRect().right;
        });
        assert.ok(inset>=-1, 'Speaker progress pushed TXT past the toolbar at '+width);
      }
      await page.setViewportSize(phone);
      // A held speaker download must not delay text or make a complete TXT partial.
      assert.equal(await copy(), expected);
      assert.equal(await save(), expected + '\n');
      assert.equal(await check(), 1);
      await el('skipVoices').click();
      await waitForResult(page);
      assert.equal(await copy(), expected);
      assert.ok(await el('notice').isHidden());
      assert.match(await el('status').textContent(), /^Готово/);
      // Returning to the home view and dropping a replacement both work
      // before the old speaker download is released.
      await monologue();
      await el('voiceWork').waitFor();
      await el('again').click();
      await el('browse').waitFor();
      assert.equal(await el('text').textContent(), '');
      await monologue();
      await el('voiceWork').waitFor();
      mode = 'broken';
      await el('text').drop({files:{
        name:'next.wav', mimeType:'audio/wav', buffer:await readFile('tests/fixtures/ru.wav')
      }});
      await el('filename').filter({hasText:'next.wav'}).waitFor();
      gate.resolve();
      await waitForResult(page);
      assert.ok(await el('notice').isHidden(), 'An unavailable voice model keeps the plain transcript');
      assert.equal(await copy(), expected);
      assert.equal(await check(), 4);
      assert.equal(await page.evaluate(() => window.asrStarts), 1, 'A voice-only stop must keep ASR warm');
      mode = 'normal';
      speakerTraffic.length = 0;
    }
    await monologue();
  } else {
    await el('example').click();
    await page.locator('#text p').first().waitFor({ timeout: 180000 });
    await el('seek').evaluate(x => {
      x.value = 1828;
      x.dispatchEvent(new Event('change'));
    });
    await page.waitForFunction(() => !document.getElementById('player').seeking);
    await el('play').click();
    await el('query').fill('night');
    await el('next').click();
    assert.ok(await el('follow').isVisible());
    before = await media();
  }
  await waitForResult(page, { timeout: 180000 });
  assert.ok(await el('notice').isHidden(), await el('notice').textContent());
  assert.deepEqual(speakerTraffic.slice().sort(), voiceModels.map(m => m.url).sort());
  assert.equal(requests, 1);
  const runs = ru && !live ? 5 : 1;
  assert.equal(await check(), runs);
  const jobs = await page.evaluate(() => window.jobs);
  assert.equal(jobs.filter(t => t === 'packets').length, runs);
  assert.ok(!jobs.includes('voice-reader'));
  assert.ok(jobs.includes('voice-ready'));
  const factor = await el('factor').textContent();
  const counters = await el('statistics').textContent();
  const words = await text();
  const labels = await copy();
  if (ru) {
    assert.ok(await manage.isHidden());
    await checkPlacement(false,true);
    assert.equal(labels, expected);
    assert.equal(await page.locator('#text .speaker-name').count(), 0);
    assert.equal(await page.locator('#speakerList input').count(), 0);
    assert.equal(await save(), expected + '\n');
  } else {
    assert.deepEqual(await media(), before);
    assert.equal(await page.locator('#text mark.current').count(), 1);
    assert.ok(await el('follow').isVisible());
    await el('clearQuery').click();
    await el('play').click();
    assert.equal(await page.locator('#text p').count(), await page.locator('#text .speaker-name').count());
    assert.equal(await page.locator('#text .stamp[tabindex="0"]').count(), 1);
    await checkPlacement(true,false);
    assert.match(labels, /^\[00:00\] Speaker 1 — /);
    assert.match(labels, /\[28:18\] Speaker 2 — /);
    await speakerCount('2 speakers');
    await manage.click();
    await el('speakers').waitFor();
    assert.ok(await el('turnEdit').isHidden());
    assert.equal(await el('speakerCount').locator('option:checked').innerText(), 'Auto (2)');
    assert.equal(await page.locator('#speakerList input').count(), 2);
    timing = await el('speakerTiming').textContent();
    assert.match(timing, /× · (WebGPU|CPU)$/);
    const second = page.locator('#speakerList button').last();
    assert.equal(await second.innerText(), '28:18');
    await second.click();
    await page.waitForFunction(() => !document.getElementById('player').seeking);
    assert.equal(Math.floor((await media())[1]), 28 * 60 + 18);
    assert.equal(await page.locator('#text p.target .speaker-name').textContent(), 'Speaker 2');
    assert.ok((await media())[2]);
    await page.setViewportSize({ width: 320, height: 568 });
    await checkPlacement(true,true);
    await speakerCount('2 speakers');
    await manage.click();
    await el('speakers').waitFor();
    assert.ok(await el('speakers').evaluate(async panel => {
      // Popover placement runs before the next paint, after beforetoggle.
      await new Promise(requestAnimationFrame);
      const box = panel.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    }));
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1220, height: 800 });
    await manage.click();
    await page.locator('#speakerList input').first().fill('Павел <QA>');
    await el('closeSpeakers').click();
    assert.match(await copy(), /Павел <QA> — /);
    assert.equal(await page.locator('#text qa').count(), 0);
    await page.locator('#text .speaker-name').first().click();
    await el('turnSpeaker').selectOption('new');
    await speakerCount('3 speakers');
    const added = page.locator('#speakerList input[data-id="3"]');
    assert.ok(await added.evaluate(x => x === document.activeElement));
    await added.fill('Alex');
    await added.press('Enter');
    const revised = await copy();
    assert.match(revised, /^\[\d\d:\d\d\] Alex — /);
    assert.equal(revised.split(' Alex — ').length, 2);
    await page.locator('#text .speaker-name').first().click();
    await el('turnSpeaker').selectOption('2');
    await speakerCount('2 speakers');
    assert.equal(await page.locator('#speakerList input').count(), 2);
    assert.match(await copy(), /^\[\d\d:\d\d\] Speaker 2 — /);
    assert.match(await copy(), /Павел <QA> — /);
    await speakerPane();
    const lastWord = await page.locator('#text i').last().elementHandle();
    await el('speakerCount').selectOption('1');
    assert.equal(await page.locator('#speakerList input').count(), 1);
    assert.equal(await page.locator('#text .speaker-name').count(), 0);
    const merged = await page.locator('#text p').evaluateAll(rows => rows.map(row =>
      '[' + row.querySelector('time').textContent + '] ' + row.lastElementChild.textContent
    ).join('\n'));
    await page.locator('#speakerList input').fill('Solo <QA>');
    await el('closeSpeakers').click();
    const original = await copy();
    assert.doesNotMatch(original, /Speaker [12]|Павел|Solo <QA>/);
    assert.equal(original, merged);
    assert.equal(await save(), original + '\n');
    assert.equal(await text(), words);
    await manage.click();
    await el('speakerCount').selectOption('');
    await el('closeSpeakers').click();
    assert.ok(await lastWord.evaluate(word => word.isConnected), 'Untouched words should keep their DOM nodes');
    await lastWord.dispose();
    await speakerCount('2 speakers');
    assert.match(await copy(), /^\[\d\d:\d\d\] Speaker 2 — /);
    assert.match(await copy(), /Павел <QA> — /);
    await speakerPane();
    await el('showSpeakers').uncheck();
    await page.keyboard.press('Escape');
    await checkPlacement(false,false);
    assert.equal(await copy(), original);
    await speakerCount('2 speakers');
    await manage.click();
    await el('showSpeakers').check();
    await page.locator('#speakerList button').first().click();
    await el('speakers').waitFor({ state: 'hidden' });
    const exported = await copy();
    assert.match(exported, /Павел <QA> — /);
    assert.ok(exported.split('\n').every(line => /^\[\d\d:\d\d\] .+ — .+/.test(line)));
    assert.equal(await save(), exported + '\n');
    assert.equal(await text(), words);
    assert.equal(await el('factor').textContent(), factor);
    assert.equal(await el('statistics').textContent(), counters);
  }
  assert.equal(await check(), runs);
  assert.equal(requests, 1);
  assert.equal(speakerTraffic.length, 2);
  assert.ok((await media())[2]);
  if (standalone && ru) {
    await page.unrouteAll({ behavior: 'wait' });
    await page.context().setOffline(true);
    await page.reload();
    await el('browse').waitFor();
    await monologue();
    await waitForResult(page);
    assert.equal(await copy(), labels);
    assert.ok(await el('notice').isHidden());
    assert.equal(speakerTraffic.length, 2);
    assert.equal(requests, 1);
  }
  await el('again').click();
  assert.ok(await manage.isHidden());
  await page.locator('footer summary').click();
  await el('forgetSpeakers').click();
  await el('forgetSpeakers').waitFor({ state: 'hidden' });
  assert.ok(await el('forget').isVisible());
  assert.equal(await el('text').textContent(), '');
  assert.equal(await page.locator('#speakerList input').count(), 0);
  console.log(
    ru ? 'RU' : 'EN',
    timing,
    'one shared stream, automatic labels, copy, TXT and separate eviction passed'
  );
  await page.close();
}
try {
  if (!live) for (const m of voiceModels) models.set(m.url, await voiceWeights(m));
  await verify(false);
  await verify(true);
  assert.deepEqual(issues, []);
} finally {
  await browser.close();
  server?.close();
}
