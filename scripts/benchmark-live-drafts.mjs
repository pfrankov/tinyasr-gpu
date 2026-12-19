// Compare preview policies on exactly the same buffers, WASM and pause detector.
// Includes feature extraction. No recognition or speaker model is loaded.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { serve } from './serve.mjs';

const { BASELINE_DIR, CANDIDATE_DIR = 'dist', CHROME_CHANNEL } = process.env;
if (!BASELINE_DIR) throw Error('Set BASELINE_DIR to a built site with live microphone support');
const previous = await readFile(resolve(BASELINE_DIR, 'live-asr.js'));
const site = await serve(0, { directory: CANDIDATE_DIR });
const browser = await chromium.launch({ channel: CHROME_CHANNEL, args: ['--mute-audio'] });
try {
  const page = await browser.newPage();
  await page.route(site.url + 'bench', route => route.fulfill({
    body:'<input type="file">', contentType:'text/html'
  }));
  await page.route(site.url + 'previous.js', route => route.fulfill({
    body:previous, contentType:'text/javascript'
  }));
  await page.goto(site.url + 'bench');
  await page.locator('input').setInputFiles('tests/fixtures/ru.wav');
  await page.evaluate(async () => {
    const [{ default:init, FeatureExtractor }, { LiveAudio }, before, after] = await Promise.all([
      import('./tinyasr.js'), import('./live-audio.js'), import('./previous.js'), import('./live-asr.js')
    ]);
    await init();
    const wav = await document.querySelector('input').files[0].arrayBuffer();
    const voice = Float32Array.from(new Int16Array(wav, 44), x => x / 32768);
    const samples = new Float32Array(60 * 16000);
    for (let i = 0; i < samples.length; i++) samples[i] = voice[i % voice.length];

    window.run = async version => {
      const live = new LiveAudio(), { port, close } = live.connect();
      const sent = [], drafts = [], pieces = [];
      const extractor = FeatureExtractor.create(true);
      let cuts = 0, bytes = 0, cutMs = 0;
      // Supply the next 512 ms on demand and flush to fix the input schedule.
      function feed() {
        if (live.length === samples.length) live.finish();
        else {
          live.write(samples.subarray(live.length, live.length + 8192));
          live.flush();
        }
      }
      feed();
      const start = performance.now();
      try {
        await (version === 'before' ? before : after).liveSpeech(port, {
          cut(pcm) {
            cuts++;
            bytes += pcm.byteLength;
            const at = performance.now();
            const length = FeatureExtractor.cut(pcm, 'ru');
            cutMs += performance.now() - at;
            return length;
          },
          infer(pcm) {
            const features = extractor.extract(pcm);
            const n = features.samples;
            features.free();
            pieces.push(n);
            return n;
          },
          commit(n) { sent.push(n); },
          preview(parts) {
            drafts.push(parts.map(p => [p.at, p.part]));
            feed();
          }
        });
        if (sent.reduce((a,b) => a+b, 0) !== samples.length) throw Error('Incomplete recording');
        return { totalMs:performance.now() - start, cutMs, cuts, bytes, updates:drafts.length,
          windows:pieces.length, transitions:JSON.stringify({ sent, drafts, pieces }) };
      } finally {
        extractor.free();
        close();
      }
    };
  });
  let expected;
  for (let pair = 0; pair <= 11; pair++) {
    for (const version of pair % 2 ? ['before','after'] : ['after','before']) {
      const { transitions, ...stats } = await page.evaluate(v => window.run(v), version);
      expected ??= transitions;
      assert.equal(transitions, expected);
      if (pair) console.log(JSON.stringify({ pair, version, ...stats }));
    }
  }
} finally {
  await browser.close();
  site.server.close();
}
