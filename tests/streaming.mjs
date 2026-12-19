// Prove both models start before the decoder is allowed to finish.
// Also hold both voice downloads until all words have already arrived.
import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { reply, spec, stubModel, voiceWeights } from './pinned.mjs';
import { voiceModels } from '../web/voice-models.js';

const { server, url } = await serve(0, { sdk: true });
const kind = { chromium, firefox, webkit }[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(
  kind === chromium ? { channel: process.env.CHROME_CHANNEL, args: ['--mute-audio'] } : {}
);
try {
  const page = await browser.newPage();
  const issues = [];
  page.on('pageerror', e => issues.push(e.message));
  const gate = Promise.withResolvers();
  await page.exposeFunction('releaseDownloads', gate.resolve);
  await stubModel(page, spec('ru'));
  for (const model of voiceModels) {
    const bytes = await voiceWeights(model);
    await page.route(model.url, async route => {
      await gate.promise;
      return reply(route, bytes);
    });
  }
  await page.goto(url);
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'source';
    input.type = 'file';
    document.body.append(input);
  });
  await page.locator('#source').setInputFiles('tests/fixtures/ru.wav');
  const result = await page.evaluate(async () => {
    const { Transcriber } = await import('./tinyasr.mjs');
    const source = document.querySelector('#source').files[0];
    const wav = new Uint8Array(await source.arrayBuffer());
    function repeat(count) {
      const bytes = wav.slice(0, 44);
      const n = (wav.length - 44) * count;
      const v = new DataView(bytes.buffer);
      v.setUint32(4, 36 + n, true);
      v.setUint32(40, n, true);
      return new Blob([bytes, ...Array(count).fill(wav.subarray(44))], { type: 'audio/wav' });
    }
    const deadline = AbortSignal.timeout(120000);
    const asr = new Transcriber({ language: 'ru', backend: 'auto' });
    const events = [];
    const delayed = await asr.transcribe(repeat(65), {
      signal: deadline,
      diarization: true,
      onProgress(e) {
        if (e.type === 'transcribed') {
          events.push('text ready');
          window.releaseDownloads();
        }
      },
      onSpeakerProgress(e) {
        if (e.type === 'ready') events.push('voices ready');
      }
    });
    const runs = [];
    for (const transcriber of [asr, new Transcriber({ language: 'ru', backend: 'cpu', cpuWorkers: 2 })]) {
      try {
        const audio = repeat(25),
          read = audio.slice.bind(audio);
        const first = Promise.withResolvers(),
          voice = Promise.withResolvers();
        const ready = Promise.all([first.promise, voice.promise]);
        let consumed = 0,
          maxRead = 0,
          firstText,
          firstVoice,
          held = false;
        audio.slice = (start, end) => {
          const block = read(start, end);
          const load = block.arrayBuffer.bind(block);
          block.arrayBuffer = async () => {
            if (start >= 1024 * 1024 && !held) {
              held = true;
              await ready;
            }
            maxRead = Math.max(maxRead, block.size);
            consumed += block.size;
            return load();
          };
          return block;
        };
        const preview = [];
        const r = await transcriber.transcribe(audio, {
          signal: deadline,
          diarization: true,
          onWaveform(block) {
            preview.push(block);
          },
          onProgress(e) {
            if (e.type === 'ready' && !preview.length) throw Error('Waveform waited for the model');
            if (e.type === 'segment') {
              const block = preview.shift();
              if (!block || block.start !== e.start || block.end !== e.end ||
                  block.levels.length !== e.levels.length || block.levels.some((v, i) => v !== e.levels[i]))
                throw Error('The live waveform must precede and match every ASR window');
            }
            if (e.type === 'segment' && e.text && !firstText) {
              firstText = consumed;
              first.resolve();
            }
          },
          onSpeakerProgress(e) {
            if (e.type === 'analyzing' && !firstVoice) {
              firstVoice = consumed;
              voice.resolve();
            }
          }
        });
        if (preview.length) throw Error('Extra waveform windows');
        if (r.backend === 'WebGPU') {
          // The next read cannot complete until the GPU publishes an
          // incomplete batch. A timeout must not look like EOF to the SDK.
          const uninterrupted = await transcriber.transcribe(repeat(45), { signal: deadline, onWaveform() {} });
          const blocked = repeat(45);
          const slice = blocked.slice.bind(blocked);
          const second = Promise.withResolvers();
          const tenth = Promise.withResolvers();
          let shown = 0, paused = false, stalled = false;
          blocked.slice = (start, end) => {
            const part = slice(start, end);
            if (start >= 2 * 1024 * 1024) {
              const load = part.arrayBuffer.bind(part);
              part.arrayBuffer = async () => {
                if (start >= 5 * 1024 * 1024) {
                  stalled = true;
                  await tenth.promise;
                } else {
                  paused = true;
                  await second.promise;
                }
                return load();
              };
            }
            return part;
          };
          const resumed = await transcriber.transcribe(blocked, {
            signal: AbortSignal.timeout(15000),
            onWaveform() {},
            onProgress(e) {
              if (e.type !== 'segment') return;
              if (++shown === 2) second.resolve();
              if (shown === 10) tenth.resolve();
            }
          });
          if (!paused || !stalled || shown < 10 ||
              JSON.stringify(resumed.segments) !== JSON.stringify(uninterrupted.segments))
            throw Error('Stalled input changed the transcript or lost words');
        }
        runs.push({
          backend: r.backend,
          firstText,
          firstVoice,
          held,
          consumed,
          maxRead,
          size: audio.size,
          duration: r.duration,
          voiceDuration: r.diarization.duration,
          words: r.text.length,
          voices: r.diarization.speakerCount
        });
      } finally {
        transcriber.close();
      }
    }
    // Hold only the optional cached voice initialization. A picker can
    // return a valid recording while that worker is still starting.
    const engine = new Transcriber({language:'ru',backend:'cpu',cpuWorkers:1});
    const send = Worker.prototype.postMessage;
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    const order = [];
    const timeout = AbortSignal.timeout(15000);
    Worker.prototype.postMessage = function (data,...args) {
      if (data.type === 'voice-model' && !data.port) {
        held.resolve();
        return release.promise.then(() => send.call(this,data,...args));
      }
      return send.call(this,data,...args);
    };
    try {
      const warm = engine.warmup({diarization:true});
      await Promise.race([held.promise, warm.then(()=>{ throw Error('No voice warmup'); })]);
      const r = await engine.transcribe(source,{
        diarization:true, signal:timeout,
        onProgress(e) {
          if (e.type==='transcribed') {
            order.push('text');
            release.resolve();
          }
        },
        onSpeakerProgress(e) { if (e.type==='ready') order.push('voices'); }
      });
      if (!await warm || !r.text || !r.diarization) throw Error('Incomplete warm start');
    } finally {
      Worker.prototype.postMessage = send;
      engine.close();
    }
    return { events, delayed: delayed.duration, voice: delayed.diarization.duration, runs, order };
  });
  assert.deepEqual(result.events, ['text ready', 'voices ready']);
  assert.deepEqual(result.order, ['text','voices']);
  assert.equal(result.delayed, 351);
  assert.equal(result.voice, result.delayed);
  for (const r of result.runs) {
    assert.ok(r.held && r.firstText <= 1048576 && r.firstVoice <= 1048576);
    assert.ok(r.words > 500);
    assert.equal(r.duration, 135);
    assert.equal(r.voices, 1);
    assert.equal(r.duration, r.voiceDuration);
    assert.ok(r.maxRead <= 524288);
    assert.equal(r.size, r.consumed, 'one pass over the WAV');
  }
  if (process.env.REQUIRE_WEBGPU === '1') assert.equal(result.runs[0].backend, 'WebGPU');
  assert.equal(result.runs[1].backend, 'CPU');
  assert.deepEqual(issues, []);
  console.log(
    browser.version(),
    'Full text before delayed speaker weights, both models before EOF',
    result.runs
  );
} finally {
  await browser.close();
  server.close();
}
