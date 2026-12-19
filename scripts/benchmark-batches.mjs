// Pure inference on a prepared TinyASR corpus. Pack across files, retain
// boundaries, run a full warm-up, then compare every measured transcript.
// This uses the direct WASM API. scripts/corpus.mjs measures individual calls.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve, basename } from 'node:path';
import { chromium } from 'playwright';
import { serve } from './serve.mjs';
import { spec } from '../tests/pinned.mjs';
import { recognitionOptions } from './recognition-options.mjs';

const [directory,runs='3',language='ru']=process.argv.slice(2);
const count=Number(runs);
if (!directory || !Number.isInteger(count) || count<1 || count>7) {
  throw Error('Usage: node scripts/benchmark-batches.mjs CORPUS [RUNS 1..7] [LANGUAGE]');
}
const pack=spec(language);
const recognition=await recognitionOptions(language);
const weights=resolve(process.env.TINYASR_MODELS_DIR || '.cache',pack.name+'.gz');
const manifest=JSON.parse(await readFile(join(directory,'manifest.json'),'utf8'));
assert.ok(Array.isArray(manifest.files) && manifest.files.length>0 && manifest.files.length<=10000);
const files=manifest.files.map(({file,rate,frames})=>{
  assert.equal(rate,16000);
  assert.ok(Number.isSafeInteger(frames) && frames>0);
  assert.equal(basename(file),file);
  assert.match(file,/\.wav$/i);
  return resolve(directory,'audio',file);
});
assert.equal(new Set(files).size,files.length);
// Match native/tinyasr_cuda/corpus.py audio_digest. Verify actual bytes
// outside the timed region and keep only one file open at a time.
for (const [i,path] of files.entries()) {
  const hash=createHash('sha256');
  for await (const block of createReadStream(path)) hash.update(block);
  assert.equal(hash.digest('hex'),manifest.files[i].sha256,'Audio changed: '+basename(path));
}
const inputSha256=createHash('sha256')
  .update(JSON.stringify(manifest.files,['file','frames','rate','sha256'])).digest('hex');
const {server,url}=await serve();
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  // Initialize the actual adapter in a new headless process before using it.
  const cdp=await browser.newBrowserCDPSession();
  await cdp.send('SystemInfo.getInfo');
  await page.route(url+'bench',r=>r.fulfill({
    contentType:'text/html',body:'<!doctype html><input type=file multiple>'
  }));
  await page.goto(url+'bench');
  await page.locator('input').setInputFiles([weights,...files]);
  const width=await page.evaluate(async ({language,pack,recognition})=>{
    const {default:init,AudioFile,TinyASR}=await import('./tinyasr.js');
    const {applyDictionary,dictionaryPlan}=await import('./dictionary.js');
    const {wordTimes}=await import('./timing.js');
    const {suggestWords}=await import('./suggestions.js');
    const {personalDictionary}=await import('./personal.js');
    const {locale}=await import('./languages.js');
    const {gpuWindowLimit}=await import('./parallelism.js');
    const {readAhead}=await import('./read-ahead.js');
    await init();
    const [archive,...audio]=document.querySelector('input').files;
    const {unpack}=await import('./weights.js');
    if (archive.size!==pack.gzipSize) throw Error('Unexpected archive size');
    const data=await unpack(pack,new Uint8Array(await archive.arrayBuffer()));
    const model=await TinyASR.load(data,language,'webgpu');
    const decoder=model.take_decoder();
    const spelling=dictionaryPlan(language,recognition.dictionary);
    const segmenter=new Intl.Segmenter(locale(language),{granularity:'word'});
    decoder.configure(spelling?.terms??'',recognition.beam);
    const limit=gpuWindowLimit(navigator.hardwareConcurrency,navigator.deviceMemory);
    const width=await model.prepare_search(decoder,limit);
    if (model.backend!=='WebGPU' || width<2) throw Error('No batch WebGPU backend');
    window.run=async()=>{
      const rows=[],batch=[],owners=[];
      let milliseconds=0,groups=0;
      async function submit() {
        const started=performance.now();
        const result=await model.recognize(batch,decoder);
        milliseconds+=performance.now()-started;
        if (result.length!==batch.length) throw Error('Dropped windows');
        groups++;
        for (const [i,r] of result.entries()) {
          const dest=owners[i];
          let text=r.text;
          if (spelling || recognition.wordScores) {
            const words=wordTimes(text,r.frames,segmenter,dest.samples/16000,
              (dest.samples+r.samples)/16000,recognition.wordScores?r.margins:undefined);
            const part=applyDictionary({text,words},spelling,segmenter);
            text=part.text;
            if (recognition.wordScores) dest.segments.push(part);
          }
          if (text) dest.text.push(text);
          else dest.empty_parts++;
          dest.parts++;
          dest.samples+=r.samples;
          r.free();
        }
        batch.length=owners.length=0;
      }
      for (const file of audio) {
        const row={file:file.name,text:[],samples:0,parts:0,empty_parts:0};
        if (recognition.wordScores) row.segments=[];
        rows.push(row);
        const reader=readAhead(file.size,(a,b)=>file.slice(a,b).arrayBuffer());
        const input=await AudioFile.open(reader,file.size,language);
        try {
          for(let w;(w=await input.next_window());) {
            batch.push(w);
            owners.push(row);
            if (batch.length===width) await submit();
          }
        } finally {input.free();}
      }
      if (batch.length) await submit();
      if (recognition.wordScores) {
        // Replay the app's decision step outside model timing. Start each
        // pass with an empty, in-memory vocabulary and keep file boundaries.
        const memory=new Map();
        const db=personalDictionary({getItem:k=>memory.get(k)??null,
          setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)});
        for (const [i,row] of rows.entries()) {
          const {words:knownWords,strong}=db.history(language);
          const d=suggestWords(row.segments,{language,dictionary:recognition.dictionary,knownWords,strong});
          db.observe(language,d.learned,d.strong,audio[i].size);
          row.words=[];
          row.review=[];
          row.automatic=[];
          for (const {text,words} of row.segments) for (const w of words) {
            const hint=d.suggestions.get(w);
            if (d.checks.has(w)) row.review.push(row.words.length);
            if (hint?.automatic) row.automatic.push([row.words.length,hint.text]);
            row.words.push([text.slice(w.from,w.to),w.margin]);
          }
          delete row.segments;
        }
      }
      return {groups,milliseconds,rows:rows.map(({text,samples,...meta})=>({
        ...meta,duration_s:samples/16000,text:text.join(' ')
      }))};
    };
    window.release=()=>{decoder.free(); model.free();};
    return width;
  },{language,pack,recognition});
  let reference;
  for (let i=0;i<=count;i++) {
    const {rows,groups,milliseconds}=await page.evaluate(()=>window.run());
    assert.equal(rows.length,files.length);
    let samples=0,nonempty=0,parts=0,emptyParts=0,emptyFiles=0;
    for (const [j,row] of rows.entries()) {
      const {file,frames}=manifest.files[j];
      assert.equal(row.file,file);
      assert.equal(Math.round(row.duration_s*16000),frames);
      samples+=frames;
      if (row.text) nonempty+=frames;
      else emptyFiles++;
      parts+=row.parts;
      emptyParts+=row.empty_parts;
    }
    assert.equal(samples,Math.round(manifest.seconds*16000));
    const predictions=rows.map(r=>JSON.stringify(r)+'\n').join('');
    const digest=createHash('sha256').update(predictions).digest('hex');
    if(i===0) {
      reference=digest;
      process.stdout.write(predictions);
    }
    assert.equal(digest,reference,'Transcript changed after warm-up');
    console.error(JSON.stringify({run:i,warmup:i===0,browser:browser.version(),dataset:manifest.dataset,
      beam:recognition.beam,wordScores:recognition.wordScores,dictionarySize:recognition.dictionary.length,
      language,inputSha256,width,files:rows.length,parts,emptyParts,emptyFiles,groups,audio_s:samples/16000,
      nonempty_s:nonempty/16000,compute_s:milliseconds/1000,realtime_x:(nonempty/16000)/(milliseconds/1000),sha256:digest}));
  }
  await page.evaluate(()=>window.release());
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  server.close();
}
