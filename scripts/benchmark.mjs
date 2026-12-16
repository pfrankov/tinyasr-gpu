// An otherwise empty page hosts the distributable module. Timing excludes
// network and setup. Each run receives the same local Blob, not a transcript.
import { chromium, webkit, firefox } from 'playwright';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { serve } from './serve.mjs';

const [backend, file, language = 'ru', repetitions = '3'] = process.argv.slice(2);
const count = Number(repetitions);
if (!['webgpu','cpu','auto'].includes(backend) || !file ||
    !Number.isInteger(count) || count<1 || count>10) {
  throw Error('Usage: node scripts/benchmark.mjs webgpu|cpu|auto FILE [LANGUAGE] [RUNS 1..10]');
}
const kind = ({chromium,firefox,webkit})[process.env.BROWSER ?? 'chromium'];
const cpuWorkers = process.env.CPU_WORKERS ? Number(process.env.CPU_WORKERS) : undefined;
const {server,url} = await serve(0,{sdk:true});
const browser = await kind.launch(kind===chromium ?
  {channel:process.env.CHROME_CHANNEL,args:['--mute-audio']} : {});
try {
  const page = await browser.newPage();
  await page.route(url+'bench',r=>r.fulfill({body:'<!doctype html><input type="file" multiple>',contentType:'text/html'}));
  if (process.env.TINYASR_MODELS_DIR) {
    const {spec,stubModel} = await import('../tests/pinned.mjs');
    await stubModel(page,spec(language));
  }
  await page.goto(url+'bench');
  await page.locator('input').setInputFiles([resolve('tests/fixtures/ru.wav'),resolve(file)]);
  await page.evaluate(async options => {
    const { Transcriber } = await import('./tinyasr.mjs');
    const asr = new Transcriber(options);
    const [warmup,recording] = document.querySelector('input').files;
    await asr.transcribe(warmup);
    window.measure = async () => {
      const {backend,cpuWorkers,duration,computeMs,elapsedMs,totalMs,text,segments} = await asr.transcribe(recording);
      const bytes = new TextEncoder().encode(JSON.stringify(segments));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      const timingSha256 = Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
      return {backend,cpuWorkers,duration,computeMs,elapsedMs,totalMs,text,segments:segments.length,timingSha256};
    };
    window.release = () => asr.close();
  },{language,backend,cpuWorkers});
  const runs = [];
  let digest, timingSha256;
  for (let i=0;i<count;i++) {
    const {text,...sample} = await page.evaluate(()=>window.measure());
    if (backend!=='auto' && sample.backend.toLowerCase()!==backend) throw Error('Unexpected backend');
    if (!(sample.computeMs>0 && sample.computeMs<=sample.elapsedMs+1 && sample.elapsedMs<=sample.totalMs+1)) {
      throw Error('Invalid inference timing');
    }
    const hash = createHash('sha256').update(text).digest('hex');
    if (digest && (digest!==hash || timingSha256!==sample.timingSha256)) {
      throw Error('Text, timing or backend changed between runs');
    }
    digest = hash;
    timingSha256 = sample.timingSha256;
    runs.push(sample);
    console.log(JSON.stringify({run:i+1,...sample,realtimeX:sample.duration*1000/sample.computeMs}));
  }
  function median(key) {
    const sorted=runs.map(r=>r[key]).sort((a,b)=>a-b);
    return (sorted[Math.floor((count-1)/2)]+sorted[Math.floor(count/2)])/2;
  }
  const medianComputeMs=median('computeMs');
  console.log(JSON.stringify({browser:browser.version(),language,medianComputeMs,
    medianTotalMs:median('totalMs'),realtimeX:runs[0].duration*1000/medianComputeMs,
    sha256:digest,timingSha256}));
  await page.evaluate(()=>window.release());
} finally {
  await browser.close();
  server.close();
}
