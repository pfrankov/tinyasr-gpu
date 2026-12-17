// Exercise the device boundary in the compiled worker and genuine CPU
// inference. No device patch is part of the shipped application.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { serve } from '../scripts/serve.mjs';
import { voiceModels } from '../web/voice-models.js';
import { reply, voiceWeights } from './pinned.mjs';

const { server, url } = await serve();
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL, args: ['--mute-audio'] });
const source = await readFile('dist/worker.js', 'utf8');
const models = new Map();

function missingAdapter() {
  Object.defineProperty(navigator, 'gpu', { value: undefined });
}
function loseEmbedding() {
  let device,
    forward = 0;
  const request = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (...args) {
    device = await request.apply(this, args);
    return device;
  };
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (commands) {
    submit.call(this, commands);
    // Ignore the weight upload, destroy the actual device during the
    // embedding pass after successful segmentation.
    if (commands.length && ++forward === 2) device.destroy();
  };
}

async function exercise(inject) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() =>
    Object.defineProperty(window, 'indexedDB', {
      get() {
        throw Error('storage denied');
      }
    })
  );
  await page.route(url + 'blank', r => r.fulfill({ body: '<input type="file">', contentType: 'text/html' }));
  await page.route(url + 'worker.js', r =>
    r.fulfill({
      body: '(' + inject.toString() + ')();\n' + source,
      contentType: 'application/javascript'
    })
  );
  let loaded = 0;
  for (const [link, value] of models)
    await page.route(link, r => {
      loaded++;
      return reply(r, value);
    });
  await page.goto(url + 'blank');
  await page.locator('input').setInputFiles('tests/fixtures/ru.wav');
  const result = await page.evaluate(async () => {
    const api = await import('./transcriber.js');
    const file = document.querySelector('input').files[0];
    const states = [];
    const auto = await api.diarize(file, {
      onProgress: e => {
        if (e.type === 'ready' || e.type === 'analyzing') states.push(e.backend);
      }
    });
    const cpu = await api.diarize(file, { backend: 'cpu' });
    let strict = false;
    try {
      await api.diarize(file, { backend: 'webgpu' });
    } catch {
      strict = true;
    }
    const before = await api.speakerModelState();
    await api.forgetSpeakerModels();
    return {
      before,
      after: await api.speakerModelState(),
      strict,
      states,
      fallback: Boolean(auto.fallback),
      duration: auto.duration,
      speakers: auto.speakerCount,
      same: JSON.stringify(auto.turns) === JSON.stringify(cpu.turns)
    };
  });
  assert.deepEqual(result, {
    before: 'session',
    after: 'missing',
    strict: true,
    states: [inject === missingAdapter ? 'CPU' : 'WebGPU', 'CPU'],
    fallback: true,
    duration: 5.4,
    speakers: 1,
    same: true
  });
  assert.equal(loaded, voiceModels.length);
  assert.deepEqual(errors, []);
  await page.close();
  console.log(inject.name, 'CPU recovery, strict WebGPU and memory-only cache passed');
}
try {
  for (const m of voiceModels) models.set(m.url, await voiceWeights(m));
  await exercise(missingAdapter);
  if (process.env.REQUIRE_WEBGPU === '1') await exercise(loseEmbedding);
} finally {
  await browser.close();
  server.close();
}
