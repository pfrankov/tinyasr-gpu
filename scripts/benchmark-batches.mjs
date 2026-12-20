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
import { spec, stubRanking } from '../tests/pinned.mjs';
import { recognitionOptions } from './recognition-options.mjs';

const [directory,runs='3',language='ru',option]=process.argv.slice(2);
const improve=option==='--improve', capture=option==='--candidates', acoustic=option==='--acoustic';
const score=!capture && !acoustic;
const count=Number(runs);
if (!directory || !Number.isInteger(count) || count<1 || count>7 || (option && !improve && !capture && !acoustic)) {
  throw Error('Usage: node scripts/benchmark-batches.mjs CORPUS [RUNS 1..7] [LANGUAGE] [--improve|--candidates|--acoustic]');
}
const pack=spec(language);
const recognition=await recognitionOptions(language,improve||capture?{...process.env,BEAM:'5',WORD_SCORES:'1'}:process.env,acoustic);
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
const {server,url}=await serve(0,{directory:process.env.CANDIDATE_DIR});
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page=await browser.newPage();
  if (score) await stubRanking(page,language);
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
  const width=await page.evaluate(async ({language,pack,recognition,improve,capture,score})=>{
    const {default:init,AudioFile,TinyASR}=await import('./tinyasr.js');
    const {applyDictionary,dictionaryPlan}=await import('./dictionary.js');
    const {wordTimes,selectRefinedSegments}=await import('./timing.js');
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
    const ranking=score || capture ? await import('./rerank.js') : null;
    const bits=score ? await (await import('./models.js')).loadRanking(language,{signal:new AbortController().signal}) : null;
    const limit=gpuWindowLimit(navigator.hardwareConcurrency,navigator.deviceMemory);
    async function configure(beam) {
      decoder.configure(spelling?.terms??'',beam);
      const width=await model.prepare_search(decoder,limit);
      if (model.backend!=='WebGPU' || width<2) throw Error('No batch WebGPU backend');
      return width;
    }
    async function pass(beam,width) {
      const rows=[],batch=[],owners=[];
      const rerank=score && (beam!==1 || Boolean(bits));
      let milliseconds=0,groups=0,rankMs=0;
      let previousFile,rank;
      async function submit() {
        const started=performance.now();
        const result=await model.recognize(batch,decoder);
        milliseconds+=performance.now()-started;
        if (result.length!==batch.length) throw Error('Dropped windows');
        groups++;
        for (const [i,r] of result.entries()) {
          const dest=owners[i];
          let text=r.text;
          if (spelling || recognition.wordScores || rerank) {
            const start=dest.samples/16000, end=(dest.samples+r.samples)/16000;
            const frames=r.frames,margins=recognition.wordScores||rerank?r.margins:undefined;
            const words=wordTimes(text,frames,segmenter,start,end,margins);
            const main={start,end,text,words};
            let selected=main;
            if (rerank) {
              const t=performance.now();
              if (previousFile!==dest) {
                rank=ranking.createRanker(segmenter,spelling,bits);
                previousFile=dest;
              }
              const rivals=beam===1?r.take_substitutions():ranking.takeCandidates(r);
              const input={...main,frames,margins};
              const picked=ranking.rankWindow(rank,input,rivals,segmenter);
              if (picked!==input) dest.reranked++;
              rankMs+=performance.now()-t;
              selected={start,end,text:picked.text,words:recognition.wordScores?picked.words:
                wordTimes(picked.text,picked.frames,segmenter,start,end)};
            } else if (capture && beam!==1) {
              const rivals=ranking.takeCandidates(r).map(c=>({
                start,end,text:c.text,gap:c.gap,words:wordTimes(c.text,c.frames,segmenter,start,end,c.margins)
              }));
              dest.windows.push({main,rivals});
            }
            const part=applyDictionary(selected,spelling,segmenter);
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
        if (beam!==1 && capture) row.windows=[];
        if (score) row.reranked=0;
        if (recognition.wordScores) row.segments=[];
        rows.push(row);
        const reader=readAhead(file.size,(a,b)=>file.slice(a,b).arrayBuffer());
        const input=await AudioFile.open(reader,file.size,language,beam);
        try {
          for(let w;(w=await input.next_window());) {
            batch.push(w);
            owners.push(row);
            if (batch.length===width) await submit();
          }
        } finally {input.free();}
      }
      if (batch.length) await submit();
      return {rows,groups,milliseconds:milliseconds+rankMs,rankMs};
    }
    // The first version already exists when Improve is clicked. Compute
    // it once, outside the repeated second-pass model timings.
    const first=improve||capture?(await pass(1,await configure(1))).rows:null;
    const width=await configure(recognition.beam);
    window.run=async()=>{
      const {rows,groups,milliseconds,rankMs}=await pass(recognition.beam,width);
      if (recognition.wordScores) {
        // Replay the app's decision step outside model timing. Start each
        // pass with an empty, in-memory vocabulary and keep file boundaries.
        const memory=new Map();
        const db=recognition.acousticOnly ? null : personalDictionary({getItem:k=>memory.get(k)??null,
          setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)});
        for (const [i,row] of rows.entries()) {
          if (first) {
            const old=first[i].segments;
            row.segments=selectRefinedSegments(old,row.segments);
            if (capture) for (const [j,w] of row.windows.entries()) {
              w.first=old[j];
              w.kept=row.segments[j]===old[j];
            }
            row.kept=row.segments.filter((s,j)=>s===old[j]).length;
            row.text=row.segments.map(s=>s.text).filter(Boolean);
            row.empty_parts=row.parts-row.text.length;
          }
          let review;
          if (db) {
            const {words:knownWords,strong}=db.history(language);
            review=suggestWords(row.segments,{language,dictionary:recognition.dictionary,knownWords,strong});
            db.observe(language,review.learned,review.strong,audio[i].size);
          }
          row.words=[];
          row.review=[];
          row.automatic=[];
          for (const {text,words} of row.segments) for (const w of words) {
            const hint=review?.suggestions.get(w);
            if (review?.checks.has(w)) row.review.push(row.words.length);
            if (hint?.automatic) row.automatic.push([row.words.length,hint.text]);
            row.words.push([text.slice(w.from,w.to),w.margin]);
          }
          delete row.segments;
        }
      }
      return {groups,milliseconds,rankMs,rows:rows.map(({text,samples,...meta})=>({
        ...meta,duration_s:samples/16000,text:text.join(' ')
      }))};
    };
    window.release=()=>{decoder.free(); model.free();};
    return width;
  },{language,pack,recognition,improve,capture,score});
  let reference;
  for (let i=0;i<=count;i++) {
    const {rows,groups,milliseconds,rankMs}=await page.evaluate(()=>window.run());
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
      ...(improve?{kept:rows.reduce((n,row)=>n+row.kept,0)}:{}),
      ...(score?{rankMs,reranked:rows.reduce((n,row)=>n+row.reranked,0)}:{}),
      beam:recognition.beam,wordScores:recognition.wordScores,dictionarySize:recognition.dictionary?.length??0,
      acousticOnly:acoustic,
      language,inputSha256,width,files:rows.length,parts,emptyParts,emptyFiles,groups,audio_s:samples/16000,
      nonempty_s:nonempty/16000,compute_s:milliseconds/1000,realtime_x:(nonempty/16000)/(milliseconds/1000),sha256:digest}));
  }
  await page.evaluate(()=>window.release());
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  server.close();
}
