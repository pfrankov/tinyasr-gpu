// Run the public, self-contained SDK in a blank page. Use the real graphs
// on both backends and enforce the boundary between ASR and speaker models.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';
import { serve } from '../scripts/serve.mjs';
import { voiceModels, speakerModelBytes } from '../web/voice-models.js';
import { voiceWeights, reply } from './pinned.mjs';

const { server, url } = await serve(0, { sdk: true });
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL, args: ['--mute-audio'] });
const errors = [],
  requests = [];
const weights = new Map();
try {
  for (const spec of voiceModels) weights.set(spec.url, await voiceWeights(spec));
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const r = route.request(),
      addr = r.url();
    if (addr === url) return route.fulfill({ contentType: 'text/html', body: '<input type="file">' });
    if (addr === url + 'tinyasr.mjs' || addr.startsWith('blob:')) return route.continue();
    if (r.method() !== 'GET' || !weights.has(addr)) {
      errors.push('Unexpected request ' + new URL(addr).origin);
      return route.abort();
    }
    requests.push(addr);
    await delay(250);
    return reply(route, weights.get(addr));
  });
  await page.goto(url);
  await page.locator('input').setInputFiles('tests/fixtures/ru.wav');
  const setup = await page.evaluate(async () => {
    const api = (window.api = await import('./tinyasr.mjs'));
    const file = (window.short = document.querySelector('input').files[0]);
    const failed = async (blob, options) => {
      try {
        await api.diarize(blob, options);
        return 'no error';
      } catch (e) {
        return e.name;
      }
    };
    const invalid = await Promise.all([
      failed(new Blob()),
      failed(file, { backend: 'cuda' }),
      failed(file, { speakers: 33 }),
      failed(file, { cpuWorkers: 100 }),
      failed(file, { signal: AbortSignal.abort() }),
      failed(new Blob(['bad']))
    ]);
    return { invalid, state: await api.speakerModelState(), size: api.speakerModelBytes };
  });
  assert.deepEqual(setup, {
    invalid: ['TypeError', 'RangeError', 'RangeError', 'RangeError', 'AbortError', 'Error'],
    state: 'missing',
    size: speakerModelBytes
  });
  assert.deepEqual(requests, []);
  const first = await page.evaluate(async () => {
    const progress = [];
    const { regroup, ...r } = await api.diarize(window.short, {
      backend: 'cpu',
      onProgress(e) {
        if (e.type === 'download') progress.push(e.loaded);
      }
    });
    return { r, progress, state: await api.speakerModelState() };
  });
  assert.equal(first.state, 'saved');
  assert.equal(first.r.speakerCount, 1);
  assert.equal(first.progress.at(-1), speakerModelBytes);
  assert.ok(first.progress.every((n, i) => !i || n >= first.progress[i - 1]));
  assert.ok(first.r.computeMs > 0 && first.r.computeMs <= first.r.elapsedMs + 1);
  assert.ok(first.r.totalMs - first.r.elapsedMs >= 240);
  assert.deepEqual(requests.sort(), [...weights.keys()].sort());
  await page.context().setOffline(true);
  await page.locator('input').setInputFiles('web/example-en.opus');
  const results = await page.evaluate(async strict => {
    const file = document.querySelector('input').files[0];
    const auto = await api.diarize(file, { backend: strict ? 'webgpu' : 'auto' });
    const begin = performance.now();
    const mono = auto.regroup(1),
      again = auto.regroup();
    const regroupMs = performance.now() - begin;
    const abort = new AbortController();
    let cancelled;
    try {
      await api.diarize(file, {
        backend: 'cpu',
        cpuWorkers: 2,
        signal: abort.signal,
        onProgress(e) {
          if (e.type === 'analyzing') abort.abort();
        }
      });
    } catch (e) {
      cancelled = e.name;
    }
    const cpu = await api.diarize(file, { backend: 'cpu', cpuWorkers: 4 });
    const silent = new Uint8Array(await window.short.arrayBuffer());
    silent.fill(0, 44);
    const quiet = await api.diarize(new Blob([silent]), { backend: 'cpu' });
    const take = ({ speakerCount, duration, computeMs, elapsedMs, totalMs, backend, cpuWorkers, turns }) => ({
      speakerCount,
      duration,
      computeMs,
      elapsedMs,
      totalMs,
      backend,
      cpuWorkers,
      turns: turns.length,
      change: turns.find(t => t.speaker === 2)?.start
    });
    await api.forgetSpeakerModels();
    return {
      auto: take(auto),
      cpu: take(cpu),
      cancelled,
      regroupMs,
      mono: mono.speakerCount,
      equivalent: JSON.stringify(again.turns) === JSON.stringify(auto.turns),
      quiet: quiet.turns,
      state: await api.speakerModelState()
    };
  }, process.env.REQUIRE_WEBGPU === '1');
  for (const r of [results.auto, results.cpu]) {
    assert.equal(r.speakerCount, 2);
    assert.equal(r.duration, 3600);
    assert.ok(r.computeMs > 0 && r.elapsedMs >= r.computeMs - 1 && r.totalMs >= r.elapsedMs - 1);
    assert.ok(r.change > 1600 && r.change < 1800, JSON.stringify(r));
  }
  assert.equal(results.cpu.backend, 'CPU');
  assert.equal(results.cpu.cpuWorkers, 4);
  assert.equal(results.mono, 1);
  assert.equal(results.cancelled, 'AbortError');
  assert.ok(results.equivalent);
  assert.deepEqual(results.quiet, []);
  assert.equal(results.state, 'missing');
  assert.equal(requests.length, 2);
  assert.deepEqual(errors, []);
  console.log('Standalone diarization SDK, offline hour, worker cancellation and silence passed', results);
} finally {
  await browser.close();
  server.close();
}
