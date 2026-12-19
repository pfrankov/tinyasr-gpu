// Usage: node scripts/corpus.mjs webgpu data/fleurs-dev/audio > /tmp/run.jsonl
// Use a freshly built dist/. Each recording reaches the same worker API as
// the UI. Progress and timing go to stderr, predictions go to stdout.
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { serve } from './serve.mjs';

const [mode, dir, option] = process.argv.slice(2);
const live = option === '--live';
if (!['webgpu', 'cpu'].includes(mode) || !dir || (option && !live)) {
  throw Error('Usage: node scripts/corpus.mjs webgpu|cpu AUDIO_DIRECTORY [--live]');
}
const files = (await readdir(dir)).filter(n => n.toLowerCase().endsWith('.wav')).sort();
if (!files.length) throw Error('No WAV recordings');
const { server, url } = await serve(0,{directory:process.env.CANDIDATE_DIR});
const browser = await chromium.launch({ channel:process.env.CHROME_CHANNEL, args:['--mute-audio'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error(e.message));
  if (process.env.TINYASR_MODELS_DIR) {
    const { stubModel, spec } = await import('../tests/pinned.mjs');
    await stubModel(page, spec('ru'));
  }
  await page.goto(url);
  await page.evaluate(async ({backend,live}) => {
    const {Transcriber,LiveAudio} = await import('./transcriber.js');
    window.recognizer = new Transcriber({backend});
    if (live) {
      // Quality only. Require an actual draft before sending the rest, so
      // the final pass must incorporate both old audio and unseen samples.
      const context = new OfflineAudioContext(1,1,16000);
      window.capture = async file => {
        const audio = await context.decodeAudioData(await file.arrayBuffer());
        if (audio.numberOfChannels!==1 || audio.length<=2560) throw Error('Expected mono speech longer than 160 ms');
        const pcm=audio.getChannelData(0);
        const head=Math.max(2560,Math.min(14*16000,Math.floor(pcm.length/2)));
        const source=new LiveAudio();
        let partialCount=0;
        const pending=window.recognizer.transcribe(source,{
          wordScores:true,signal:AbortSignal.timeout(120000),
          onPartial(){
            if (++partialCount!==1) return;
            source.write(pcm.subarray(head));
            source.finish();
          }
        });
        source.write(pcm.subarray(0,head));
        source.flush();
        const result=await pending;
        if (!partialCount || result.duration!==pcm.length/16000) throw Error('Incomplete live recording');
        const data=new TextEncoder().encode(JSON.stringify(result.segments));
        const digest=await crypto.subtle.digest('SHA-256',data);
        const segmentSha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
        return {...result,partialCount,segmentSha256};
      };
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'batch';
    input.multiple = true;
    document.body.append(input);
  }, {backend:mode,live});
  await page.locator('#batch').setInputFiles('tests/fixtures/ru.wav');
  await page.evaluate(async () => {
    const result = await window.recognizer.transcribe(document.getElementById('batch').files[0]);
    if (!result.text) throw Error('No text during warm-up');
  });
  let audio = 0, compute = 0;
  for (let i = 0; i < files.length; i += 20) {
    const batch = files.slice(i,i+20).map(f=>resolve(dir,f));
    await page.locator('#batch').setInputFiles(batch);
    const rows = await page.evaluate(async live => {
      const out = [];
      for (const file of document.getElementById('batch').files) {
        const r = await (live ? window.capture(file) : window.recognizer.transcribe(file));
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
          ...(live ? {partialCount:r.partialCount,segmentSha256:r.segmentSha256} : {}),
          elapsed_s:r.totalMs/1000, compute_s:r.computeMs/1000,
          empty_ranges_s:r.segments.filter(s=>!s.text).map(s=>[s.start,s.end])});
      }
      return out;
    },live);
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
