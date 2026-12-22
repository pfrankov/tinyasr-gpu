// Use the exact demo decoder for every recognizer. Only "score" reads a book.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { endianness } from 'node:os';
import { join } from 'node:path';
import { examples } from '../web/examples.js';
import { normalizeWords, wordErrors } from '../web/wer.js';

const engines={tinyasr:'WhisperServer','tinyasr-fast':'WhisperServer',gigaam:'PyTorch',parakeet:'NeMo','whisper-turbo':'whisper.cpp','whisper-large':'whisper.cpp'};

const [action,dir,runs,...extra]=process.argv.slice(2);
if (!dir || extra.length || !(action==='audio' ? !runs : action==='score' && runs))
  throw Error('Usage: node scripts/benchmark-demo-models.mjs audio WAV_DIR | score WAV_DIR RUN_DIR');

const sha=data=>createHash('sha256').update(data).digest('hex');
const samples=3600*16000;

// Mono IEEE float, including a fact chunk. Avoid a second lossy encode,
// integer rounding, normalizing the level or prescribing segment boundaries.
function header() {
  const h=Buffer.alloc(58);
  h.write('RIFF'); h.writeUInt32LE(50+samples*4,4); h.write('WAVEfmt ',8);
  h.writeUInt32LE(18,16); h.writeUInt16LE(3,20); h.writeUInt16LE(1,22);
  h.writeUInt32LE(16000,24); h.writeUInt32LE(64000,28);
  h.writeUInt16LE(4,32); h.writeUInt16LE(32,34);
  h.write('fact',38); h.writeUInt32LE(4,42); h.writeUInt32LE(samples,46);
  h.write('data',50); h.writeUInt32LE(samples*4,54);
  return h;
}

async function audio() {
  assert.equal(endianness(),'LE');
  const {default:init,AudioFile}=await import('../dist/tinyasr.js');
  await init({module_or_path:await readFile('dist/tinyasr_bg.wasm')});
  await mkdir(dir,{recursive:true});
  for (const [code,example] of Object.entries(examples)) {
    const input=await readFile(join('web',example.file));
    const output=await open(join(dir,code+'.wav'),'wx');
    let reader,total=0;
    try {
      reader=await AudioFile.open({read:async(a,b)=>input.subarray(a,b)},input.length,code,1);
      await output.writeFile(header());
      for (let x; (x=await reader.next_pcm());) {
        await output.writeFile(Buffer.from(x.buffer,x.byteOffset,x.byteLength));
        total+=x.length;
      }
      assert.equal(total,samples);
    } finally {
      reader?.free();
      await output.close();
    }
  }
}

// Keep the length and location of a whisper.cpp repetition visible even
// when it fills the rest of the file. Never repair the scored transcript.
async function repeatedSegments(stem,code,model,text) {
  if (!model.startsWith('whisper-')) return ['','',''];
  const raw=JSON.parse(await readFile(stem+'.whisper.json','utf8'));
  assert.equal(raw.params.language,code);
  assert.equal(raw.model.text.layer,model==='whisper-turbo'?4:32);
  const parts=raw.transcription;
  assert.deepEqual(parts.map(p=>p.text.trim()),text.trimEnd().split(/\r?\n/).map(line=>line.trim()));
  let first=0,longest=0,start,end;
  for (let i=0;i<parts.length;i++) {
    if (i && parts[i].text.trim()!==parts[i-1].text.trim()) first=i;
    if (i-first+1>longest) {
      longest=i-first+1;
      start=parts[first].offsets.from;
      end=parts[i].offsets.to;
    }
  }
  return [longest,start,end];
}

async function score() {
  const data=['language,model,run,warmup,gpu,backend,engine,reference_words,output_words,edits,wer,ms,realtime_x,'+
    'identical_segments,from_ms,to_ms,audio_sha256,wav_sha256,reference_sha256,transcript_sha256,model_ms'];
  let device;
  for (const [code,example] of Object.entries(examples)) {
    const bytes=await readFile(join('web',example.reference));
    assert.equal(sha(bytes),example.referenceHash);
    const {audio,vocabulary,words}=JSON.parse(bytes);
    assert.equal(sha(await readFile(join('web',example.file))),audio);
    const reference=words.map(i=>vocabulary[i]);
    const wav=await readFile(join(dir,code+'.wav'));
    assert.deepEqual(wav.subarray(0,58),header());
    assert.equal(wav.length,58+4*samples);
    const waveform=sha(wav);
    for (const model of Object.keys(engines)) {
      for (let run=0;run<=3;run++) {
        const stem=join(runs,model,code+'-'+run);
        const info=JSON.parse(await readFile(stem+'.json','utf8'));
        const text=await readFile(stem+'.txt','utf8');
        const {gpu,ms,transcript}=info;
        device??=gpu;
        assert.match(gpu,/^NVIDIA [^,"\n\r]+$/);
        assert.deepEqual([info.backend,info.engine],["cuda",engines[model]],stem);
        assert.deepEqual([info.language,info.model,info.run,info.warmup,gpu,info.wav,transcript],
          [code,model,run,run===0,device,waveform,sha(text)],stem);
        assert.ok(Number.isFinite(ms) && ms>0,stem);
        if (info.engine==='WhisperServer') {
          assert.ok(info.model_ms>0 && info.model_ms<=ms,stem);
        } else assert.equal(info.model_ms,undefined,stem);
        const tokens=normalizeWords(text);
        assert.ok(tokens.length,stem);
        const edits=wordErrors(reference,tokens);
        // At 24,000×, rounding to a microsecond before dividing moves the
        // rate by up to 0.08×. Retain sub-microsecond times for short runs.
        const duration=ms.toFixed(ms<1000?6:3);
        data.push([code,model,run,info.warmup,gpu,info.backend,info.engine,reference.length,tokens.length,edits,
          (100*edits/reference.length).toFixed(2),duration,(3600000/ms).toFixed(3),
          ...await repeatedSegments(stem,code,model,text),audio,waveform,example.referenceHash,transcript,info.model_ms?.toFixed(3)??''].join(','));
      }
    }
  }
  console.log(data.join('\n'));
}

if (action==='audio') await audio();
else await score();
