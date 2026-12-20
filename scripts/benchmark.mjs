// An otherwise empty page hosts the distributable module. Warm up once,
// then time each complete call and its separate model-only intervals.
import { chromium, webkit, firefox } from 'playwright';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { serve } from './serve.mjs';
import { readRttm, diarizationScore } from './diarization-score.mjs';
import { recognitionOptions } from './recognition-options.mjs';

const [backend, file, language = 'ru', repetitions = '3', mode, rttm] = process.argv.slice(2);
const diarization = mode === '--speakers';
const count = Number(repetitions);
if (!['webgpu','cpu','auto'].includes(backend) || !file || (mode && !diarization) ||
    !Number.isInteger(count) || count<1 || count>10) {
  throw Error('Usage: node scripts/benchmark.mjs webgpu|cpu|auto FILE [LANGUAGE] [RUNS 1..10] [--speakers [REFERENCE.rttm]]');
}
const reference = rttm ? readRttm(await readFile(rttm,'utf8')) : null;
const demoWER=process.env.DEMO_WER==='1';
if (demoWER && process.env.DICTIONARY) throw Error('Unset DICTIONARY for a fresh demo vocabulary');
const recognition=await recognitionOptions(language,process.env,process.env.ACOUSTIC_ONLY==='1');
async function demoScore(text) {
  const {examples}=await import('../web/examples.js');
  const {normalizeWords,wordErrors}=await import('../web/wer.js');
  const control=language==='ru' && resolve(file)===resolve('tests/fixtures/white-nights-ru.opus');
  const clip=examples[language];
  if (!control && (!clip || resolve(file)!==resolve('web',clip.file)))
    throw Error('DEMO_WER=1 requires a known recording and its matching language');
  // Keep historical reference words out of the app and all recognition inputs.
  const reference=control
    ? execFileSync('git',['show','8becc5c065c5ed89fa7b68014bbc180f12f1ff4b:web/example.wer.json'])
    : await readFile(resolve('web',clip.reference));
  const expected=control?'ac615f350c686a6c3840f49bd7baf22dca9c6da66c2f3b964c5ae50df1b2c769':clip.referenceHash;
  const {words,vocabulary,audio}=JSON.parse(reference);
  const sha=data=>createHash('sha256').update(data).digest('hex');
  if (sha(reference)!==expected || sha(await readFile(file))!==audio)
    throw Error('Demo or reference changed');
  const errors=wordErrors(words.map(i=>vocabulary[i]),normalizeWords(text));
  return {audioSha256:audio,wordErrors:errors,referenceWords:words.length,wer:100*errors/words.length};
}
const kind = ({chromium,firefox,webkit})[process.env.BROWSER ?? 'chromium'];
const cpuWorkers = process.env.CPU_WORKERS ? Number(process.env.CPU_WORKERS) : undefined;
const {server,url} = await serve(0,{sdk:true,directory:process.env.CANDIDATE_DIR});
const browser = await kind.launch(kind===chromium ?
  {channel:process.env.CHROME_CHANNEL,args:['--mute-audio']} : {});
try {
  const page = await browser.newPage();
  await page.route(url+'bench',r=>r.fulfill({body:'<!doctype html><input type="file" multiple>',contentType:'text/html'}));
  if (process.env.TINYASR_MODELS_DIR) {
    const {spec,stubModel,stubSpeakers} = await import('../tests/pinned.mjs');
    await stubModel(page,spec(language));
    if (diarization) await stubSpeakers(page);
  }
  await page.goto(url+'bench');
  await page.locator('input').setInputFiles([resolve('tests/fixtures/ru.wav'),resolve(file)]);
  await page.evaluate(async options => {
    const { Transcriber } = await import('./tinyasr.mjs');
    const asr = new Transcriber(options);
    const [warmup,recording] = document.querySelector('input').files;
    const request={...options.recognition,diarization:options.diarization};
    const warm=await asr.transcribe(warmup,request);
    if (request.acousticOnly && !warm.acousticOnly) throw Error('This SDK does not support acousticOnly');
    if (warm.speakerError) throw warm.speakerError;
    window.measure = async () => {
      const marks = {};
      let phrases = 0;
      const start=performance.now();
      const elapsed=()=>performance.now()-start;
      const result=await asr.transcribe(recording, {
        ...request,
        onProgress(e) {
          if (e.type==='segment' && e.text) {
            phrases++;
            if (phrases===1) marks.firstTextMs = elapsed();
            if (phrases===7) marks.sevenPhrasesMs = elapsed();
            if (phrases===20) marks.twentyPhrasesMs = elapsed();
          }
          if (e.type==='transcribed') marks.transcribedMs=elapsed();
        },
        onSpeakerProgress(e) {
          if (e.type==='analyzing') marks.firstAnalysisMs ??= elapsed();
        },
        onAudio: options.diarization ? audio => {
          if (audio!==recording) marks.soundtrackMs=elapsed();
        } : undefined
      });
      if (result.speakerError) throw result.speakerError;
      const {backend,cpuWorkers,duration,computeMs,elapsedMs,totalMs,text,segments,diarization:voices}=result;
      if (voices) {
        if (duration!==voices.duration) throw Error('Speaker timeline mismatch');
        Object.assign(marks,{voiceBackend:voices.backend,voiceMs:voices.computeMs,
          speakers:voices.speakerCount,turns:voices.turns});
      }
      const bytes = new TextEncoder().encode(JSON.stringify(segments));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      const timingSha256 = Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
      return {backend,cpuWorkers,duration,computeMs,elapsedMs,totalMs,text,segments:segments.length,timingSha256,...marks};
    };
    window.release = () => asr.close();
  },{language,backend,cpuWorkers,diarization,recognition});
  const runs = [];
  let digest, timingSha256, turnsSha256, lastText;
  for (let i=0;i<count;i++) {
    const {text,turns,...sample} = await page.evaluate(()=>window.measure());
    if (backend!=='auto' && sample.backend.toLowerCase()!==backend) throw Error('Unexpected backend');
    if (!(sample.computeMs>0 && sample.computeMs<=sample.elapsedMs+1 && sample.elapsedMs<=sample.totalMs+1)) {
      throw Error('Invalid inference timing');
    }
    const hash = createHash('sha256').update(text).digest('hex');
    if (diarization) {
      if (!turns || !(sample.voiceMs>0) || (backend!=='auto' && sample.voiceBackend.toLowerCase()!==backend))
        throw Error('Missing speaker analysis or unexpected speaker backend');
      const current = createHash('sha256').update(JSON.stringify(turns)).digest('hex');
      if (turnsSha256 && turnsSha256!==current) throw Error('Speaker turns changed between runs');
      turnsSha256 = current;
      if (reference) sample.score=diarizationScore(reference,turns,sample.duration);
    }
    if (digest && (digest!==hash || timingSha256!==sample.timingSha256)) {
      throw Error('Text, timing or backend changed between runs');
    }
    digest = hash;
    lastText=text;
    timingSha256 = sample.timingSha256;
    runs.push(sample);
    console.log(JSON.stringify({run:i+1,...sample,sha256:digest,turnsSha256,
      realtimeX:sample.duration*1000/sample.computeMs}));
  }
  function median(key) {
    if (runs.some(r=>r[key]==null)) return;
    const sorted=runs.map(r=>r[key]).sort((a,b)=>a-b);
    return (sorted[Math.floor((count-1)/2)]+sorted[Math.floor(count/2)])/2;
  }
  const medianComputeMs=median('computeMs');
  const accuracy=demoWER?await demoScore(lastText):{};
  console.log(JSON.stringify({browser:browser.version(),language,medianComputeMs,
    ...accuracy,
    beam:recognition.beam,wordScores:recognition.wordScores,dictionarySize:recognition.dictionary?.length??0,
    acousticOnly:Boolean(recognition.acousticOnly),
    medianTotalMs:median('totalMs'),realtimeX:runs[0].duration*1000/medianComputeMs,
    medianFirstTextMs:median('firstTextMs'), medianSevenPhrasesMs:median('sevenPhrasesMs'),
    medianTwentyPhrasesMs:median('twentyPhrasesMs'),
    ...(diarization ? {medianTranscribedMs:median('transcribedMs'), medianFirstAnalysisMs:median('firstAnalysisMs'),
      medianVoiceMs:median('voiceMs'),turnsSha256} : {}), sha256:digest,timingSha256}));
  await page.evaluate(()=>window.release());
} finally {
  await browser.close();
  server.close();
}
