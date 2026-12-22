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

// The WhisperServer CLI accepts PCM16. Both demos decode to an exact
// multiple of 1/32768, so we can supply the same samples to every engine.
function header(pcm16=false) {
  if (pcm16) {
    const h=Buffer.alloc(44);
    h.write('RIFF'); h.writeUInt32LE(36+samples*2,4); h.write('WAVEfmt ',8);
    h.writeUInt32LE(16,16); h.writeUInt16LE(1,20); h.writeUInt16LE(1,22);
    h.writeUInt32LE(16000,24); h.writeUInt32LE(32000,28);
    h.writeUInt16LE(2,32); h.writeUInt16LE(16,34);
    h.write('data',36); h.writeUInt32LE(samples*2,40);
    return h;
  }
  const h=Buffer.alloc(58);
  h.write('RIFF'); h.writeUInt32LE(50+samples*4,4); h.write('WAVEfmt ',8);
  h.writeUInt32LE(18,16); h.writeUInt16LE(3,20); h.writeUInt16LE(1,22);
  h.writeUInt32LE(16000,24); h.writeUInt32LE(64000,28);
  h.writeUInt16LE(4,32); h.writeUInt16LE(32,34);
  h.write('fact',38); h.writeUInt32LE(4,42); h.writeUInt32LE(samples,46);
  h.write('data',50); h.writeUInt32LE(samples*4,54);
  return h;
}

function lossless16(x) {
  const pcm=new Int16Array(x.length);
  for (let i=0;i<x.length;i++) {
    pcm[i]=x[i]*32768;
    if (!Object.is(pcm[i]/32768,x[i])) throw Error('Demo samples cannot round-trip through PCM16');
  }
  return Buffer.from(pcm.buffer);
}

async function audio() {
  assert.equal(endianness(),'LE');
  const {default:init,AudioFile}=await import('../dist/tinyasr.js');
  await init({module_or_path:await readFile('dist/tinyasr_bg.wasm')});
  await mkdir(dir,{recursive:true});
  for (const [code,example] of Object.entries(examples)) {
    const input=await readFile(join('web',example.file));
    const output=await open(join(dir,code+'.wav'),'wx');
    let reader,cli,total=0;
    try {
      cli=await open(join(dir,code+'-16.wav'),'wx');
      reader=await AudioFile.open({read:async(a,b)=>input.subarray(a,b)},input.length,code,1);
      await output.writeFile(header());
      await cli.writeFile(header(true));
      for (let x; (x=await reader.next_pcm());) {
        await output.writeFile(Buffer.from(x.buffer,x.byteOffset,x.byteLength));
        await cli.writeFile(lossless16(x));
        total+=x.length;
      }
      assert.equal(total,samples);
    } finally {
      reader?.free();
      await output.close();
      await cli?.close();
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
  assert.equal(endianness(),'LE');
  const data=['language,model,run,warmup,gpu,backend,engine,reference_words,output_words,edits,wer,ms,realtime_x,'+
    'identical_segments,from_ms,to_ms,audio_sha256,wav_sha256,reference_sha256,transcript_sha256,model_ms,pcm_sha256'];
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
    const pcm=sha(wav.subarray(58));
    const cli=await readFile(join(dir,code+'-16.wav'));
    assert.deepEqual(cli.subarray(0,44),header(true));
    assert.equal(cli.length,44+2*samples);
    const cliWaveform=sha(cli);
    // Byte 58 is unaligned for Float32Array. Verify one block at a time.
    for (let i=0;i<samples;i+=262144) {
      const stop=Math.min(samples,i+262144);
      const floats=new Float32Array(wav.buffer.slice(wav.byteOffset+58+i*4,wav.byteOffset+58+stop*4));
      assert.ok(lossless16(floats).equals(cli.subarray(44+i*2,44+stop*2)),code+' PCM mismatch');
    }
    for (const model of Object.keys(engines)) {
      const server=engines[model]==='WhisperServer';
      const input=server?cliWaveform:waveform;
      // --benchmark 3 performs its own warm-up and reports only timed calls.
      for (let run=server?1:0;run<=3;run++) {
        const stem=join(runs,model,code+'-'+run);
        const info=JSON.parse(await readFile(stem+'.json','utf8'));
        const text=await readFile(stem+'.txt','utf8');
        const {gpu,ms,transcript}=info;
        device??=gpu;
        assert.match(gpu,/^NVIDIA [^,"\n\r]+$/);
        assert.deepEqual([info.backend,info.engine],["cuda",engines[model]],stem);
        assert.deepEqual([info.language,info.model,info.run,info.warmup,gpu,info.wav,transcript],
          [code,model,run,run===0,device,input,sha(text)],stem);
        assert.ok(Number.isFinite(ms) && ms>0,stem);
        if (info.engine==='WhisperServer') {
          assert.ok(info.model_ms>0 && info.model_ms<=ms,stem);
        } else assert.equal(info.model_ms,undefined,stem);
        const tokens=normalizeWords(text);
        assert.ok(tokens.length,stem);
        const edits=wordErrors(reference,tokens);
        // At 24,000×, rounding to a microsecond before dividing moves the
        // rate by up to 0.08×. Retain sub-microsecond times for short runs.
        const duration=ms.toFixed(server || ms<1000?6:3);
        data.push([code,model,run,info.warmup,gpu,info.backend,info.engine,reference.length,tokens.length,edits,
          (100*edits/reference.length).toFixed(2),duration,(3600000/ms).toFixed(3),
          ...await repeatedSegments(stem,code,model,text),audio,input,example.referenceHash,transcript,info.model_ms?.toFixed(3)??'',pcm].join(','));
      }
    }
  }
  console.log(data.join('\n'));
}

if (action==='audio') await audio();
else await score();
