// Probe the same one-word SDK request as the editor. References stay in
// Node. Only the recording, cue position and first-pass checks go to Chrome.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {basename, resolve} from 'node:path';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';
import {spec, stubModel} from '../tests/pinned.mjs';

const [directory, predictions] = process.argv.slice(2);
if (!directory || !predictions) throw Error('Usage: node scripts/benchmark-choices.mjs FLEURS_DIR BEAM_1.jsonl');
const cases = JSON.parse(execFileSync('python3', [
  '-B', 'scripts/score-review.py', resolve(directory, 'references.tsv'), predictions, '--choices'
], {maxBuffer:4 * 1024 * 1024}));
assert.ok(cases.length && cases.length <= 10000);
const samples = Map.groupBy(cases, row => row.file);
for (const name of samples.keys()) {
  assert.equal(basename(name), name);
  assert.match(name, /\.wav$/i);
}

const browser = await chromium.launch({channel:process.env.CHROME_CHANNEL, args:['--mute-audio']});
const {server,url} = await serve(0, {sdk:true});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const model = spec('ru');
  let downloads = 0;
  page.on('request', r => { if (r.url() === model.url) downloads++; });
  await stubModel(page, model);
  await page.goto(url);
  await page.evaluate(async () => {
    const {Transcriber} = await import('./tinyasr.mjs');
    const asr = new Transcriber({language:'ru', backend:'webgpu'});
    const input = document.createElement('input');
    input.id = 'wav';
    input.type = 'file';
    document.body.append(input);
    window.probe = async cases => {
      const file = input.files[0];
      const {segments} = await asr.transcribe(file, {wordScores:true});
      const positions = segments.flatMap(s => s.words.map((_, i) => [s, i]));
      const rows = [];
      for (const {index, label, margin} of cases) {
        const [s, i] = positions[index];
        const w = s.words[i];
        if (s.text.slice(w.from, w.to) !== label || w.margin !== margin)
          throw Error('First pass differs for ' + file.name + ' at cue ' + index);
        const start = performance.now();
        const choices = await asr.alternatives(file, s, i);
        rows.push({choices, ms:performance.now() - start});
      }
      return rows;
    };
    window.finish = () => asr.close();
  });
  const times = [];
  let first = 0, any = 0, offered = 0;
  for (const [name, targets] of samples) {
    await page.locator('#wav').setInputFiles(resolve(directory, 'audio', name));
    const readings = await page.evaluate(rows => window.probe(rows),
      targets.map(({index,label,margin}) => ({index,label,margin})));
    assert.equal(readings.length, targets.length);
    for (const [i, {choices, ms}] of readings.entries()) {
      assert.ok(choices.length <= 4 && new Set(choices).size === choices.length);
      const hit = choices.findIndex(s => s.normalize('NFKC').toLowerCase().replaceAll('ё','е') === targets[i].expected);
      if (choices.length) offered++;
      if (hit >= 0) any++;
      if (hit === 0) first++;
      times.push(ms);
    }
  }
  await page.evaluate(() => window.finish());
  assert.deepEqual(errors, []);
  assert.equal(downloads, 1);
  times.sort((a,b) => a-b);
  const quantile = p => Math.round(times[Math.ceil(times.length*p)-1]);
  console.log(JSON.stringify({browser:browser.version(), files:samples.size, words:times.length, offered,
    first, any, median_ms:quantile(.5), p95_ms:quantile(.95)}));
} finally {
  await browser.close();
  server.close();
}
