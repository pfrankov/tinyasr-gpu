// Usage: node scripts/corpus.mjs webgpu data/fleurs-dev/audio > /tmp/run.jsonl
// Use a freshly built dist/. Each recording reaches the same worker API as
// the UI. Progress and timing go to stderr, predictions go to stdout.
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { serve } from './serve.mjs';

const [mode, dir] = process.argv.slice(2);
if (!['webgpu', 'cpu'].includes(mode) || !dir) {
  throw Error('Usage: node scripts/corpus.mjs webgpu|cpu AUDIO_DIRECTORY');
}
const files = (await readdir(dir)).filter(n => n.toLowerCase().endsWith('.wav')).sort();
if (!files.length) throw Error('No WAV recordings');
const { server, url } = await serve();
const browser = await chromium.launch({ channel:process.env.CHROME_CHANNEL, args:['--mute-audio'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error(e.message));
  if (process.env.TINYASR_MODELS_DIR) {
    const { stubModel, spec } = await import('../tests/pinned.mjs');
    await stubModel(page, spec('ru'));
  }
  await page.goto(url);
  await page.evaluate(async backend => {
    const {Transcriber} = await import('./transcriber.js');
    window.recognizer = new Transcriber({backend});
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'batch';
    input.multiple = true;
    document.body.append(input);
  }, mode);
  await page.locator('#batch').setInputFiles('tests/fixtures/ru.wav');
  await page.evaluate(async () => {
    const result = await window.recognizer.transcribe(document.getElementById('batch').files[0]);
    if (!result.text) throw Error('No text during warm-up');
  });
  let audio = 0, compute = 0;
  for (let i = 0; i < files.length; i += 20) {
    const batch = files.slice(i,i+20).map(f=>resolve(dir,f));
    await page.locator('#batch').setInputFiles(batch);
    const rows = await page.evaluate(async () => {
      const out = [];
      for (const file of document.getElementById('batch').files) {
        const r = await window.recognizer.transcribe(file);
        for (const { start, end, words, text } of r.segments) {
          let t = start, offset = 0;
          for (const word of words) {
            if (!(t <= word.start && word.start <= word.end && word.end <= end &&
                offset <= word.from && word.from < word.to && word.to <= text.length)) {
              throw Error('Invalid word time or offset for ' + file.name);
            }
            t = word.end;
            offset = word.to;
          }
        }
        out.push({file:file.name, text:r.text, backend:r.backend, duration_s:r.duration,
          elapsed_s:r.totalMs/1000, compute_s:r.computeMs/1000,
          empty_ranges_s:r.segments.filter(s=>!s.text).map(s=>[s.start,s.end])});
      }
      return out;
    });
    if (rows.length!==batch.length) throw Error('Incomplete batch');
    for (const row of rows) {
      console.log(JSON.stringify(row));
      audio += row.duration_s;
      compute += row.compute_s;
    }
    console.error(`${i+rows.length}/${files.length} · ${(audio/compute).toFixed(1)}×`);
  }
  await page.evaluate(() => window.recognizer.close());
  console.error(JSON.stringify({browser:browser.version(), mode, files:files.length, audio, compute}));
} finally {
  await browser.close();
  server.close();
}
