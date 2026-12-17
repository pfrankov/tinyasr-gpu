// Time the distributable module in a blank page. Optional RTTM stays on
// the benchmark host and never participates in inference or clustering.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import { serve } from './serve.mjs';
import { voiceModels } from '../web/voice-models.js';
import { readRttm, diarizationScore } from './diarization-score.mjs';

const [backend, file, repetitions = '3', rttm] = process.argv.slice(2);
const count = Number(repetitions);
if (
  !['auto', 'cpu', 'webgpu'].includes(backend) ||
  !file ||
  !Number.isInteger(count) ||
  count < 1 ||
  count > 10
) {
  throw Error(
    'Usage: node scripts/benchmark-speakers.mjs webgpu|cpu|auto FILE [RUNS 1..10] [REFERENCE.rttm]'
  );
}
const reference = rttm ? readRttm(await readFile(rttm, 'utf8')) : null;
const cpuWorkers = process.env.CPU_WORKERS ? Number(process.env.CPU_WORKERS) : undefined;
const speakers = process.env.SPEAKERS ? Number(process.env.SPEAKERS) : undefined;
const { server, url } = await serve(0, { sdk: true });
const kind = { chromium, firefox, webkit }[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(
  kind === chromium ? { channel: process.env.CHROME_CHANNEL, args: ['--mute-audio'] } : {}
);
try {
  const page = await browser.newPage();
  await page.route(url + 'bench', route =>
    route.fulfill({ body: '<!doctype html><input type="file" multiple>', contentType: 'text/html' })
  );
  if (process.env.TINYASR_MODELS_DIR) {
    const { voiceWeights, reply } = await import('../tests/pinned.mjs');
    for (const model of voiceModels) {
      const data = await voiceWeights(model);
      await page.route(model.url, route => reply(route, data));
    }
  }
  await page.goto(url + 'bench');
  await page.locator('input').setInputFiles(['tests/fixtures/ru.wav', file]);
  const adapter = await page.evaluate(
    async options => {
      const { diarize } = await import('./tinyasr.mjs');
      const [warmup, recording] = document.querySelector('input').files;
      await diarize(warmup, { backend: options.backend });
      window.measure = async () => {
        const { regroup, ...r } = await diarize(recording, options);
        const start = performance.now();
        const regrouped = regroup(options.speakers && Math.min(options.speakers, r.maxSpeakers));
        const regroupMs = performance.now() - start;
        if (JSON.stringify(regrouped.turns) !== JSON.stringify(r.turns))
          throw Error('Unstable speaker grouping');
        return { ...r, regroupMs };
      };
      if (options.backend === 'cpu') return;
      const gpu = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (gpu?.info)
        return [gpu.info.vendor, gpu.info.architecture, gpu.info.description].filter(Boolean).join(' ');
    },
    { backend, cpuWorkers, speakers }
  );
  const runs = [];
  let digest;
  for (let i = 0; i < count; i++) {
    const { turns, ...sample } = await page.evaluate(() => window.measure());
    if (backend !== 'auto' && sample.backend.toLowerCase() !== backend) throw Error('Unexpected backend');
    if (
      !(
        sample.computeMs > 0 &&
        sample.computeMs <= sample.elapsedMs + 1 &&
        sample.elapsedMs <= sample.totalMs + 1
      )
    ) {
      throw Error('Invalid speaker timing');
    }
    const hash = createHash('sha256').update(JSON.stringify(turns)).digest('hex');
    if (digest && digest !== hash) throw Error('Speaker turns changed between runs');
    digest = hash;
    const score = reference ? diarizationScore(reference, turns, sample.duration) : undefined;
    runs.push(sample);
    console.log(
      JSON.stringify({
        run: i + 1,
        ...sample,
        turns: turns.length,
        realtimeX: (sample.duration * 1000) / sample.computeMs,
        score
      })
    );
  }
  function median(key) {
    const sorted = runs.map(r => r[key]).sort((a, b) => a - b);
    return (sorted[Math.floor((count - 1) / 2)] + sorted[Math.floor(count / 2)]) / 2;
  }
  const medianComputeMs = median('computeMs');
  console.log(
    JSON.stringify({
      browser: browser.version(),
      adapter,
      speakers,
      medianComputeMs,
      medianElapsedMs: median('elapsedMs'),
      medianTotalMs: median('totalMs'),
      medianRegroupMs: median('regroupMs'),
      realtimeX: (runs[0].duration * 1000) / medianComputeMs,
      turnsSha256: digest
    })
  );
} finally {
  await browser.close();
  server.close();
}
