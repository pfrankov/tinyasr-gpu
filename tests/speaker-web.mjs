// End-to-end speaker controls, including the original transcript on error.
// The public-site mode has no request stubs and uses a fresh browser context.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, firefox, webkit } from 'playwright';
import { voiceModels } from '../web/voice-models.js';
import { serve } from '../scripts/serve.mjs';
import { silentMedia } from './silent.mjs';
import { spec, voiceWeights, reply, stubModel } from './pinned.mjs';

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
    window.Worker = class extends Worker {
      postMessage(data, transfer) {
        window.jobs.push(data.language && data.size ? 'asr' : data.type);
        return super.postMessage(data, transfer);
      }
    };
  });
  let mode = 'normal';
  if (!live) {
    await stubModel(page, asr);
    for (const [addr, body] of models)
      await page.route(addr, async route => {
        if (mode === 'broken') return reply(route, body.subarray(1));
        if (mode === 'slow') await delay(600);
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
  await page.goto(url);
  await el('prepare').waitFor();
  assert.ok(await el('diarize').isHidden());
  if (ru) {
    await el('backend').selectOption('cpu');
    await el('audio').setInputFiles('tests/fixtures/ru.wav');
  } else await el('example').click();
  await el('again').waitFor({ timeout: 180000 });
  assert.ok(await el('diarize').isVisible(), await el('notice').textContent());
  assert.deepEqual(speakerTraffic, []);
  assert.equal(requests, 1);
  assert.equal(await check(), 1);
  const original = await copy(),
    words = await text();
  const factor = await el('factor').textContent();
  const counters = await el('statistics').textContent();
  assert.match(original, /^\[00:00\] /);
  if (ru && !live) {
    mode = 'slow';
    await Promise.all([
      page.waitForRequest(r => voiceModels.some(m => m.url === r.url())),
      el('diarize').click()
    ]);
    await el('diarize').click();
    await page.locator('#diarize:not([data-state])').waitFor();
    assert.equal(await copy(), original);
    mode = 'broken';
    await el('diarize').click();
    await el('notice').waitFor();
    assert.match(await el('notice').textContent(), /Hugging Face/);
    assert.equal(await copy(), original);
    mode = 'normal';
    speakerTraffic.length = 0;
  }
  if (!ru) {
    await el('seek').evaluate(x => {
      x.value = 1828;
      x.dispatchEvent(new Event('change'));
    });
    await page.waitForFunction(() => !document.getElementById('player').seeking);
    await el('play').click();
    await el('query').fill('night');
    await el('next').click();
    assert.ok(await el('follow').isVisible());
  }
  const hit = await el('counter').textContent();
  const before = await media();
  await el('diarize').click();
  await page.locator('#diarize[data-state="ready"],#notice:visible').waitFor({ timeout: 180000 });
  assert.ok(await el('notice').isHidden(), await el('notice').textContent());
  assert.deepEqual(speakerTraffic.sort(), voiceModels.map(m => m.url).sort());
  assert.equal(await check(), 1);
  assert.equal(await text(), words);
  assert.equal(await el('factor').textContent(), factor);
  assert.equal(await el('statistics').textContent(), counters);
  assert.deepEqual(await media(), before);
  assert.equal(await el('counter').textContent(), hit);
  assert.equal(await page.locator('#text p').count(), await page.locator('#text .speaker-name').count());
  assert.equal(await page.locator('#text .stamp[tabindex="0"]').count(), 1);
  if (!ru) {
    assert.equal(await page.locator('#text mark.current').count(), 1);
    assert.ok(await el('follow').isVisible());
    await el('clearQuery').click();
    await el('play').click();
  }
  const labels = await copy();
  assert.match(labels, ru ? /Участник 1 — / : /Speaker 1 — /);
  if (!ru) assert.match(labels, /Speaker 2 — /);
  await el('diarize').click();
  await el('speakers').waitFor();
  assert.equal(await page.locator('#speakerList input').count(), ru ? 1 : 2);
  const timing = await el('speakerTiming').textContent();
  assert.match(timing, ru ? /× · CPU$/ : /× · (WebGPU|CPU)$/);
  await page.locator('#speakerList input').first().fill('Павел <QA>');
  await el('closeSpeakers').click();
  assert.match(await copy(), /Павел <QA> — /);
  assert.equal(await page.locator('#text qa').count(), 0);
  if (!ru) {
    await page.locator('#text .speaker-name').first().click();
    await el('turnSpeaker').selectOption('new');
    const added = page.locator('#speakerList input[data-id="3"]');
    assert.ok(await added.evaluate(x => x === document.activeElement));
    await added.fill('Alex');
    await added.press('Enter');
    const revised = await copy();
    assert.match(revised, /^\[\d\d:\d\d\] Alex — /);
    assert.equal(revised.split(' Alex — ').length, 2);
    await page.locator('#text .speaker-name').first().click();
    await el('turnSpeaker').selectOption('2');
    assert.equal(await page.locator('#speakerList input').count(), 2);
    assert.match(await copy(), /^\[\d\d:\d\d\] Speaker 2 — /);
    assert.match(await copy(), /Павел <QA> — /);
    await el('diarize').click();
    await el('speakerCount').selectOption('1');
    assert.equal(await page.locator('#speakerList input').count(), 1);
    assert.doesNotMatch(await copy(), /Speaker 2|Павел/);
    await el('diarize').click();
    await el('speakerCount').selectOption('');
    await el('closeSpeakers').click();
    assert.match(await copy(), /^\[\d\d:\d\d\] Speaker 2 — /);
    assert.match(await copy(), /Павел <QA> — /);
  }
  await el('diarize').click();
  await el('showSpeakers').uncheck();
  await page.keyboard.press('Escape');
  assert.equal(await copy(), original);
  await el('diarize').click();
  await el('showSpeakers').check();
  await page.locator('#speakerList button').first().click();
  await el('speakers').waitFor({ state: 'hidden' });
  const exported = await copy();
  assert.match(exported, /Павел <QA> — /);
  assert.ok(exported.split('\n').every(line => /^\[\d\d:\d\d\] .+ — .+/.test(line)));
  assert.equal(await save(), exported + '\n');
  assert.equal(await check(), 1);
  assert.equal(requests, 1);
  assert.equal(speakerTraffic.length, 2);
  assert.ok((await media())[2]);
  if (standalone && ru) {
    await page.unrouteAll({ behavior: 'wait' });
    await page.context().setOffline(true);
    await page.reload();
    await el('browse').waitFor();
    await el('audio').setInputFiles('tests/fixtures/ru.wav');
    await el('again').waitFor();
    await el('diarize').click();
    await page.locator('#diarize[data-state="ready"]').waitFor();
    assert.equal(await copy(), labels);
    assert.equal(speakerTraffic.length, 2);
    assert.equal(requests, 1);
  }
  await el('again').click();
  await page.locator('details summary').click();
  await el('forgetSpeakers').click();
  await el('forgetSpeakers').waitFor({ state: 'hidden' });
  assert.ok(await el('forget').isVisible());
  assert.equal(await el('text').textContent(), '');
  assert.equal(await page.locator('#speakerList input').count(), 0);
  console.log(
    ru ? 'RU' : 'EN',
    timing,
    'lazy, playback, text, edit, restore, copy, TXT and separate eviction passed'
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
