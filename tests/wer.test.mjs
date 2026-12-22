import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {examples} from '../web/examples.js';
import {reportTable} from './report-table.mjs';
import {wordErrors, normalizeWords} from '../web/wer.js';

// Slow row-by-row edit distance, independent of the implementation in the demo.
function scalar(a,b) {
  let prev=Array.from({length:b.length+1},(_,i)=>i);
  for (const x of a) {
    const next=[prev[0]+1];
    for (const [j,y] of b.entries())
      next.push(Math.min(prev[j]+Number(x!==y),next[j]+1,prev[j+1]+1));
    prev=next;
  }
  return prev[b.length];
}

test('demo normalization matches the corpus scorer and counts every edit',()=>{
  assert.deepEqual(normalizeWords('Ёж… Е\u0308Ж! １２_3, To-day’s café.'),['еж','еж','12','3','to','day','s','café']);
  assert.equal(wordErrors(['once'],['twice','and','again']),3);
  assert.equal(wordErrors(['a','b','c'],[]),3);
  assert.equal(wordErrors(['the','red','door'],['the','door']),1);
});

test('word distance agrees with scalar DP across word and bit boundaries',()=>{
  let state=123;
  const sample=n=>Array.from({length:n},()=>String((state=Math.imul(1664525,state)+1013904223>>>0)%7));
  for (const n of [0,1,2,15,31,32,33,63,64,65,129,256,347]) {
    const a=sample(n);
    for (const b of [a,sample(n),sample(15),sample(n+43),['one',...a,'two']]) {
      const expected=scalar(a,b);
      assert.equal(wordErrors(a,b),expected);
      assert.equal(wordErrors(b,a),expected);
    }
  }
});

for (const [language,{file,reference,referenceBytes,referenceHash}] of Object.entries(examples)) {
  test(language+' demo has a separate word reference tied to the exact audio',async()=>{
    const clip=await readFile('web/'+file);
    const data=await readFile('web/'+reference);
    assert.equal(data.length,referenceBytes);
    assert.equal(createHash('sha256').update(data).digest('hex'),referenceHash);
    const {audio,vocabulary,words}=JSON.parse(data);
    assert.equal(audio,createHash('sha256').update(clip).digest('hex'));
    assert.equal(words.length,language==='ru'?7603:9315);
    assert.deepEqual(normalizeWords(vocabulary.join(' ')),vocabulary);
    assert.equal(new Set(vocabulary).size,vocabulary.length);
    assert.ok(words.every(id=>Number.isInteger(id) && vocabulary[id]));
    const referenceWords=words.map(id=>vocabulary[id]);
    assert.equal(wordErrors(referenceWords,referenceWords),0);
    assert.equal(wordErrors(referenceWords,referenceWords.slice(1)),1);
    assert.equal(referenceWords[0],language==='ru'?'отчего':'it');
    assert.equal(referenceWords.at(-1),language==='ru'?'лизы':'night');
  });
}

// The app carries only the two sets of aggregates, never transcripts,
// GPU dependencies or the books inside its decoder.
test('Russian White Nights has a self-contained reference for offline benchmarks',async()=>{
  const fixture='tests/fixtures/white-nights-ru';
  const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
  const bytes=await readFile(fixture+'.wer.json');
  assert.equal(sha(bytes),'ac615f350c686a6c3840f49bd7baf22dca9c6da66c2f3b964c5ae50df1b2c769');
  const {words,vocabulary,audio}=JSON.parse(bytes);
  assert.equal(audio,sha(await readFile(fixture+'.opus')));
  assert.equal(words.length,8541);
  assert.ok(words.every(id=>typeof vocabulary[id]==='string' && vocabulary[id].length));
});

test('native comparison uses the measured median on the same hour, excluding warm-up', async()=>{
  const rows=await reportTable('demo-native');
  const gpu='NVIDIA GeForce RTX 4090';
  const engines={tinyasr:'WhisperServer','tinyasr-fast':'WhisperServer',gigaam:'PyTorch',parakeet:'NeMo',
    'whisper-turbo':'whisper.cpp','whisper-large':'whisper.cpp'};
  const models=['tinyasr','tinyasr-fast','gigaam','parakeet','whisper-turbo'];
  const all=[...models,'whisper-large'];
  // Only the WhisperServer CLI omits the internal warm-up from its report.
  assert.equal(rows.length,(all.length*4-2)*Object.keys(examples).length);
  for (const [language,example] of Object.entries(examples)) {
    const {words,audio}=JSON.parse(await readFile('web/'+example.reference));
    const group=rows.filter(row=>row.language===language);
    const pcm={
      en:'749becc244ea91daaa76cb3c901cfeb95c45a94d0c99d77100360287e6c6826c',
      ru:'d4eb54f4cbe8557fba294f5696905644d5b72d1574cf8f350cc0c79886415d89'
    };
    assert.deepEqual([...new Set(group.map(row=>row.pcm_sha256))],[pcm[language]]);
    assert.equal(new Set(group.map(row=>row.wav_sha256)).size,2);
    for (const cli of [true,false]) {
      const inputs=group.filter(row=>(row.engine==='WhisperServer')===cli);
      assert.equal(new Set(inputs.map(row=>row.wav_sha256)).size,1);
    }
    assert.deepEqual(Object.keys(example.benchmark).sort(),[...models].sort());
    for (const model of all) {
      const series=group.filter(row=>row.model===model);
      assert.deepEqual(series.map(row=>+row.run),engines[model]==='WhisperServer'?[1,2,3]:[0,1,2,3]);
      for (const row of series) {
        assert.deepEqual([row.gpu,row.backend,row.engine],[gpu,'cuda',engines[model]]);
        assert.equal(row.warmup,String(row.run==='0'));
        if (row.engine==='WhisperServer') {
          assert.ok(+row.model_ms>0 && +row.model_ms<=+row.ms);
        } else assert.equal(row.model_ms,'');
        assert.equal(row.audio_sha256,audio);
        assert.equal(row.reference_sha256,example.referenceHash);
        assert.match(row.wav_sha256,/^[a-f0-9]{64}$/);
        assert.match(row.transcript_sha256,/^[a-f0-9]{64}$/);
        assert.equal(+row.reference_words,words.length);
        assert.ok(+row.output_words>0 && +row.ms>0);
        assert.equal(row.wer,(100*row.edits/words.length).toFixed(2));
        assert.ok(Math.abs(+row.realtime_x-3600000/row.ms)<.003);
      }
      // Keep the failed large-v3 series in the report, outside the demo ranking.
      if (model==='whisper-large') {
        assert.ok(series.every(row=>Number(row.identical_segments)>1 && row.to_ms-row.from_ms>40*60000));
        continue;
      }
      assert.equal(new Set(series.map(row=>row.transcript_sha256)).size,1);
      assert.equal(new Set(series.map(row=>row.edits)).size,1);
      const median=series.filter(row=>row.warmup==='false').sort((a,b)=>a.ms-b.ms)[1];
      assert.deepEqual(example.benchmark[model],{edits:+median.edits,ms:+median.ms});
    }
  }
});

test('published native numbers use the matching CUDA median and the separate compute test',async()=>{
  const readme=await readFile('README.md','utf8');
  const report=await readFile('docs/demo-native.md','utf8');
  const rows=await reportTable('demo-native');
  const names={'tinyasr-fast':'TinyASR Fast (WhisperServer)',tinyasr:'TinyASR Quality (WhisperServer)',parakeet:'Parakeet TDT v3 (NeMo)',
    gigaam:'GigaAM v4 RNN-T (PyTorch)','whisper-turbo':'Whisper large-v3-turbo (whisper.cpp)'};
  const speed=value=>Math.round(value).toLocaleString('en-US')+'×';
  for (const [id,name] of Object.entries(names)) {
    const line=[name];
    for (const lang of ['ru','en']) {
      const runs=rows.filter(r=>r.language===lang && r.model===id && r.warmup==='false')
        .sort((a,b)=>a.ms-b.ms);
      const r=runs[1];
      const duration=r.ms<1000 ? Math.round(r.ms)+' ms' : (r.ms/1000).toFixed(2)+' s';
      const displayed=Object.values(examples[lang].benchmark);
      const shortest=Math.min(...displayed.map(m=>m.ms));
      const fewest=Math.min(...displayed.map(m=>m.edits));
      const mark=(text,best)=>best?'**'+text+'**':text;
      line.push([mark(duration,+r.ms===shortest),mark(speed(3600000/r.ms),+r.ms===shortest),
        mark(r.wer+'%',+r.edits===fewest)].join(' · '));
    }
    assert.ok(readme.includes('| '+line.join(' | ')+' |'),name);
  }
  const record=JSON.parse(await readFile('docs/cuda-compute.json','utf8'));
  assert.deepEqual([record.device,record.card,record.samples,record.segments,record.duration_s],
    ['cuda','NVIDIA GeForce RTX 4090',57600000,276,3600]);
  assert.deepEqual([record.config.batch,record.config.decode,record.config.chunk],[48,256,16]);
  for(const key of ['audio_sha256','model_sha256','text_sha256']) assert.match(record[key],/^[a-f0-9]{64}$/);
  const times=record.compute_s.slice().sort((a,b)=>a-b);
  assert.equal(times.length,7);
  assert.ok(times.every(t=>Number.isFinite(t) && t>0));
  assert.deepEqual([record.best_s,record.median_s],[times[0],times[3]]);
  assert.deepEqual([record.best_x,record.median_x],[3600/times[0],3600/times[3]]);
  // Published file speeds must never be replaced by the diagnostic model-only figures.
  const section=readme.split('## Benchmarks')[1].split('## Quick start')[0];
  assert.ok(!section.includes(speed(record.best_x)) && !section.includes(speed(record.median_x)));
  assert.equal(section.split('\n').filter(s=>s.startsWith('|')).length,Object.keys(names).length+2);
  assert.match(report,/tinyasr-fast tinyasr/);
  assert.match(report,/model_ms/);
  assert.match(report,/whisper-server transcribe/);
  assert.match(report,/--benchmark 3/);
});
