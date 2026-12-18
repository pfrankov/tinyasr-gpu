// Real containers and decoder, including a video track that need not be
// playable on the test machine. FFmpeg is only used to create local inputs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { voiceModels } from '../web/voice-models.js';
import { spec, stubModel, reply, voiceWeights, waitForResult, offlineSearch } from './pinned.mjs';

const live = process.argv.includes('--public');
const standalone = process.argv.includes('--standalone');
const sdk = process.argv.includes('--sdk');
const dir = await mkdtemp(join(tmpdir(), 'tinyasr-video-'));
const file = name => join(dir, name);
const model = spec('ru');
const speech = /уделить полчаса и прогуляться по необычной деревне/i;

async function fixtures() {
  const ff = (...args) =>
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], { cwd: dir, timeout: 30000 });
  const wav = resolve('tests/fixtures/ru.wav');
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=96x64:rate=10:duration=5.4',
    '-an',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-g',
    '10',
    '-bf',
    '2',
    'silent.mp4'
  );
  const input = ['-i', 'silent.mp4', '-i', wav, '-map', '0:v', '-map', '1:a', '-ar', '48000'];
  ff(...input, '-c:v', 'copy', '-c:a', 'aac', '-ac', '2', '-movflags', '+faststart', 'lecture.mp4');
  if (sdk) {
    ff('-stream_loop', '55', '-i', 'lecture.mp4', '-c', 'copy', 'long.mp4');
  }
  ff(
    ...input,
    '-c:v',
    'libx265',
    '-x265-params',
    'pools=none:frame-threads=1:log-level=error',
    '-tag:v',
    'hvc1',
    '-c:a',
    'aac',
    'camera.MOV'
  );
  ff(...input, '-c:v', 'copy', '-c:a', 'ac3', 'unsupported.mp4');
  ff(...input, '-c:v', 'copy', '-c:a', 'alac', 'lossless.mov');
  ff(...input, '-c:v', 'copy', '-c:a', 'pcm_s24le', 'studio.mov');
  ff(
    '-i',
    'lecture.mp4',
    '-c',
    'copy',
    '-movflags',
    '+frag_keyframe+empty_moov+default_base_moof',
    'stream.mp4'
  );
  ff('-i', 'lecture.mp4', '-c', 'copy', '-movflags', '+frag_keyframe', 'initial.mp4');
  ff(
    '-i',
    'lecture.mp4',
    '-c',
    'copy',
    '-movflags',
    '+frag_keyframe+empty_moov+omit_tfhd_offset',
    'implicit.mp4'
  );
  // Shift the audio clock by 1 s, and add 0.5 s of silence after the
  // first fragment. The sample offsets and compressed bytes are unchanged.
  const fragments = await readFile(file('implicit.mp4'));
  let at = 0,
    seen = 0;
  while ((at = fragments.indexOf('tfhd', at)) !== -1) {
    at += 8;
    if (fragments.readUInt32BE(at) !== 2) continue;
    const tfdt = fragments.indexOf('tfdt', at);
    assert.ok(tfdt > at);
    const delta = seen++ === 0 ? 48000 : 72000;
    if (fragments[tfdt + 4] === 1)
      fragments.writeBigUInt64BE(fragments.readBigUInt64BE(tfdt + 8) + BigInt(delta), tfdt + 8);
    else fragments.writeUInt32BE(fragments.readUInt32BE(tfdt + 8) + delta, tfdt + 8);
  }
  assert.ok(seen > 2);
  await writeFile(file('fragment-gap.mp4'), fragments);
  ff(
    '-i',
    'silent.mp4',
    '-itsoffset',
    '1.4',
    '-i',
    wav,
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-ar',
    '44100',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    'delay.mp4'
  );
  ff(
    '-i',
    'silent.mp4',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=stereo:d=5.4',
    '-i',
    wav,
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-map',
    '2:a',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-disposition:a:0',
    '0',
    '-disposition:a:1',
    'default',
    'second.mp4'
  );
}

async function checkSdk(page) {
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'movie';
    document.body.append(input);
  });
  await page.locator('#movie').setInputFiles(file('camera.MOV'));
  const result = await page.evaluate(async () => {
    const { Transcriber, diarize } = await import('./tinyasr.mjs');
    const video = document.getElementById('movie').files[0];
    const asr = new Transcriber({ language: 'ru', backend: 'cpu' });
    try {
      const stopped = await asr
        .transcribe(video, {
          diarization: true,
          onProgress(e) {
            if (e.type === 'extracting') asr.close();
          }
        })
        .then(
          () => false,
          e => e.name === 'AbortError'
        );
      let playback;
      const progress = [],
        voice = [];
      const joint = await asr.transcribe(new Blob([video]), {
        diarization: true,
        onAudio: audio => {
          playback = audio;
        },
        onProgress: e => progress.push(e.type),
        onSpeakerProgress: e => voice.push(e.type)
      });
      const segment = joint.segments[0];
      const index = segment.words.findIndex(w => segment.text.slice(w.from, w.to) === 'полчаса');
      const spellings = await asr.alternatives(playback, segment, index);
      const direct = await asr.transcribe(video);
      const labeled = await diarize(video, { backend: 'cpu' });
      return {
        stopped,
        spellings,
        type: playback.type,
        text: joint.text,
        match: joint.text === direct.text,
        timing: [joint.duration, direct.duration, joint.diarization.duration, labeled.duration],
        counts: [joint.diarization.speakerCount, labeled.speakerCount],
        progress,
        voice,
        same: JSON.stringify(joint.diarization.turns) === JSON.stringify(labeled.turns)
      };
    } finally {
      asr.close();
    }
  });
  assert.ok(result.stopped && result.same && result.match);
  assert.ok(result.spellings.length <= 4 && !result.spellings.includes('полчаса'));
  assert.equal(result.type, 'audio/wav');
  assert.match(result.text, speech);
  assert.ok(result.timing.every(t => Math.abs(t - 5.4) < 0.002));
  assert.deepEqual(result.counts, [1, 1]);
  assert.equal(result.progress[0], 'extracting');
  assert.equal(result.progress.at(-1), 'transcribed');
  assert.ok(result.voice.includes('analyzing'));
  await page.locator('#movie').setInputFiles(file('long.mp4'));
  const partial = await page.evaluate(async () => {
    const { Transcriber } = await import('./tinyasr.mjs');
    const engine = new Transcriber({ language: 'ru', backend: 'cpu', cpuWorkers: 1 });
    let audio, end, partialSeconds;
    try {
      await engine.transcribe(document.querySelector('#movie').files[0], {
        onAudio: (file, duration) => {
          audio = file;
          partialSeconds = duration;
        },
        onProgress(e) {
          if (e.type === 'segment') {
            end = e.end;
            engine.close();
          }
        }
      });
      return {};
    } catch (error) {
      return { error: error.name, end, size: audio?.size, partialSeconds };
    } finally {
      engine.close();
    }
  });
  assert.equal(partial.error, 'AbortError');
  assert.ok(partial.end > 0 && partial.end <= 16);
  assert.equal(partial.partialSeconds, partial.end);
  assert.equal(partial.size, 44 + 2 * Math.round(16000 * partial.end));
}

async function checkApp(page, traffic) {
  const ru = standalone;
  const el = id => page.locator('#' + id);
  const jobs = () => page.evaluate(() => window.jobs.slice());
  const ready = async name => {
    await waitForResult(page);
    assert.ok(await el('notice').isHidden(), name + ' ' + (await el('notice').textContent()));
    assert.equal(await el('filename').textContent(), name);
    assert.match(await el('text').textContent(), speech);
    await page.waitForFunction(() => Number.isFinite(document.getElementById('player').duration));
    assert.ok(await el('player').evaluate(p => p.paused && !p.error));
  };
  await el('prepare').waitFor();
  await el('player').evaluate(p => (p.muted = true));
  await el('language').selectOption('ru');
  if (ru) await el('backend').selectOption('cpu');
  for (const [name, problem] of [
    ['silent.mp4', ru ? /нет звуковой дорожки/ : /no audio track/],
    ['unsupported.mp4', /AAC/]
  ]) {
    await el('audio').setInputFiles(file(name));
    await el('notice').waitFor();
    assert.match(await el('notice').textContent(), problem);
    assert.equal(await el('filename').textContent(), name);
    assert.equal(await el('diarize').count(), 0);
  }
  assert.deepEqual(traffic, []);
  await el('again').click();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), el('browse').click()]);
  await picker.setFiles(file('lecture.mp4'));
  await ready('lecture.mp4');
  const expected = [model.url, ...voiceModels.map(m => m.url)].sort();
  assert.deepEqual(traffic.slice().sort(), expected);
  const onset = () =>
    el('player').evaluate(async p => {
      const blob = await (await fetch(p.src)).blob();
      const samples = new Int16Array(await blob.slice(44).arrayBuffer());
      return [p.duration, samples.findIndex(x => Math.abs(x) > 655) / 16000];
    });
  let initial;
  const movies = [
    'lossless.mov',
    'studio.mov',
    'second.mp4',
    'stream.mp4',
    'initial.mp4',
    'implicit.mp4',
    'delay.mp4'
  ];
  for (const name of movies) {
    await el('audio').setInputFiles(file(name));
    await ready(name);
    if (name === 'implicit.mp4') initial = await onset();
  }
  const delayed = await onset();
  assert.ok(Math.abs(delayed[0] - 6.8) < 0.003 && Math.abs(delayed[1] - 2.5) < 0.03, JSON.stringify(delayed));
  await el('audio').setInputFiles(file('fragment-gap.mp4'));
  await ready('fragment-gap.mp4');
  const gap = await onset();
  // The two B-frames at 10 fps add 0.2 s of reorder delay.
  assert.ok(Math.abs(initial[0] - 5.6) < 0.003 && Math.abs(initial[1] - 1.3) < 0.03, JSON.stringify(initial));
  assert.ok(
    gap.every((value, i) => Math.abs(value - initial[i] - 1.5) < 0.001),
    JSON.stringify(gap)
  );
  await page
    .locator('header')
    .drop({ files: { name: 'camera.MOV', mimeType: '', buffer: await readFile(file('camera.MOV')) } });
  await ready('camera.MOV');
  await page.locator('#text i').filter({ hasText: /^полчаса$/ }).first().click({ modifiers: ['Alt'] });
  await page.locator('#wordDialog[open] #wordChoices[aria-busy=false]').waitFor({ state: 'attached' });
  assert.deepEqual(await page.evaluate(() => window.reviewAudio), ['audio/wav', 'alternatives']);
  await page.keyboard.press('Escape');
  const player = await el('player').getAttribute('src');
  assert.ok(Math.abs((await el('player').evaluate(p => p.duration)) - 5.4) < 0.003);
  await el('seek').evaluate(x => {
    x.value = '2';
    x.dispatchEvent(new Event('change'));
  });
  await el('play').click();
  await page.waitForFunction(() => document.getElementById('player').currentTime > 2.02);
  await el('play').click();
  await page.waitForFunction(() => document.getElementById('player').paused);
  await el('seek').evaluate(x => {
    x.value = '3';
    x.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => !document.getElementById('player').seeking);
  const position = await el('player').evaluate(p => p.currentTime);
  assert.equal(position, 3);
  await el('query').fill('полчаса');
  await page.locator('#text mark.current').waitFor();
  const before = await jobs();
  const accepted = movies.length + 3;
  assert.equal(before.filter(x => x === 'packets').length, accepted + 2);
  assert.equal(before.filter(x => x === 'asr').length, accepted + 2);
  assert.equal(before.filter(x => x === 'voice-ready').length, accepted);
  assert.ok(!before.includes('voice-reader'));
  assert.deepEqual(traffic.slice().sort(), expected);
  assert.equal(await el('player').getAttribute('src'), player);
  assert.equal(await el('player').evaluate(p => p.currentTime), position);
  assert.equal(await page.locator('#text .speaker-name').count(), 0);
  assert.equal(await el('diarize').count(), 0);
  await el('copy').click();
  await page.locator('#copy.copied').waitFor();
  const text = await page.evaluate(() => window.copied);
  assert.match(text, /^\[00:00\] Стоит уделить/);
  assert.match(text, speech);
  const [download] = await Promise.all([page.waitForEvent('download'), el('save').click()]);
  assert.equal(download.suggestedFilename(), 'camera.txt');
  assert.equal(await readFile(await download.path(), 'utf8'), text + '\n');
  await el('improve').click();
  await page.locator('#improve[data-mode=undo]').waitFor();
  assert.equal(await el('player').getAttribute('src'),player);
  assert.equal(await el('player').evaluate(p=>p.currentTime),position);
  assert.equal(await el('query').inputValue(),'полчаса');
  assert.equal((await jobs()).filter(x=>x==='voice-ready').length,accepted);
  assert.deepEqual(traffic.slice().sort(), expected);
  await el('improve').click();
  await el('copy').click();
  await page.locator('#copy.copied').waitFor();
  assert.equal(await page.evaluate(()=>window.copied),text);
  await el('audio').setInputFiles(file('silent.mp4'));
  await el('notice').waitFor();
  assert.match(await el('notice').textContent(), ru ? /сохранена/ : /still here/);
  assert.equal(await el('filename').textContent(), 'camera.MOV');
  assert.equal(await el('player').getAttribute('src'), player);
  assert.equal(await page.locator('#text .speaker-name').count(), 0);
  assert.match(await el('text').textContent(), speech);
}

let browser, server;
try {
  await fixtures();
  const site = live
    ? { url: 'https://pfrankov.github.io/tinyasr-gpu/' }
    : standalone
      ? { url: pathToFileURL(resolve('target/instant-voice-to-text.html')).href }
      : await serve(0, { sdk, prefix: '/tinyasr-gpu/' });
  server = site.server;
  const engine = { chromium, firefox, webkit }[process.env.BROWSER || 'chromium'];
  browser = await engine.launch(
    engine === chromium ? { channel: process.env.CHROME_CHANNEL, args: ['--mute-audio'] } : {}
  );
  const page = await browser.newPage({ locale: standalone ? 'ru-RU' : 'en-US', reducedMotion: 'reduce' });
  const errors = [],
    traffic = [];
  page.setDefaultTimeout(live ? 120000 : 45000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => {
    if (r.method() !== 'GET') errors.push(r.method());
    if (r.url() === model.url || voiceModels.some(m => r.url() === m.url)) traffic.push(r.url());
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText(text) {
          window.copied = text;
        }
      }
    });
    window.jobs = [];
    window.Worker = class extends Worker {
      postMessage(message, transfer) {
        window.jobs.push(message.type || 'asr');
        if (message.type === 'alternatives') {
          window.reviewAudio = [message.file.type];
          this.addEventListener('message', e => window.reviewAudio.push(e.data.type), { once: true });
        }
        return super.postMessage(message, transfer);
      }
    };
  });
  if (!live) {
    if (!sdk) await offlineSearch(page, 'ru');
    await stubModel(page, model);
    for (const m of voiceModels) {
      const body = await voiceWeights(m);
      await page.route(m.url, r => reply(r, body));
    }
  }
  await page.goto(site.url);
  if (sdk) await checkSdk(page);
  else await checkApp(page, traffic);
  assert.deepEqual(errors, []);
  console.log(
    browser.version(),
    live ? 'Pages' : standalone ? 'standalone' : sdk ? 'SDK' : 'local',
    'MP4 and MOV passed'
  );
} finally {
  await browser?.close();
  server?.close();
  await rm(dir, { recursive: true, force: true });
}
