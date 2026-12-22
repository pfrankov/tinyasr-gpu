import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import { reportTable } from './report-table.mjs';

const rows = name => reportTable('optimization/' + name);
const numbers = value => value.split(' ').map(Number);
const sha = value => assert.match(value, /^[a-f0-9]{64}$/);

test('the CUDA results cover every stream count on the verified 4090',async()=>{
  const streams = await rows('cuda-stream');
  assert.deepEqual(streams.map(r=>+r.streams),[1,8,32,128]);
  for (const r of streams) {
    assert.deepEqual([+r.steps,+r.audio_s_per_stream,+r.repeats],[320,102.5375,9]);
    sha(r.text_sha256);
    sha(r.probe_token_sha256);
    const elapsed = numbers(r.elapsed_s).sort((a,b)=>a-b);
    assert.equal(elapsed.length,+r.repeats);
    assert.equal(numbers(r.first_ms).length,+r.repeats);
    const rate = r.audio_s_per_stream*r.streams/elapsed[Math.floor(elapsed.length/2)];
    assert.ok(Math.abs(rate/r.audio_per_second-1)<1e-5);
    assert.ok(+r.step_p50_ms<=+r.step_p95_ms && +r.step_p95_ms<=+r.step_p99_ms);
  }
  const cli = await rows('cuda-hour');
  assert.equal(cli.length,3);
  const read=name=>readFile('docs/'+name,'utf8').then(JSON.parse);
  const env=await read('optimization/cuda-environment.json'), batch=await read('cuda-compute.json');
  assert.equal(env.card,batch.card);
  assert.equal(env.streaming_pcm16_wav_sha256,batch.audio_sha256);
  assert.equal(env.model_sha256,batch.model_sha256);
  assert.ok(Object.hasOwn(env,batch.tool));
  assert.equal(cli.map(row=>Number(row.sec)).sort((a,b)=>a-b)[1].toFixed(5),'37.02035');
  assert.equal(new Set(cli.map(r=>r.output_sha256)).size,1);
  for (const r of cli) {
    sha(r.output_sha256);
    assert.equal(+r.audio_s,3600);
    assert.ok(Math.abs(r.x*r.sec-3600)<1e-6);
  }
  const quality=await rows('cuda-quality');
  for (const mode of ['stream','files']) for (const split of ['fleurs-dev','fleurs-test']) {
    const matched=quality.filter(r=>r.mode===mode && r.split===split);
    assert.equal(matched.length,1);
    const [r]=matched;
    sha(r.predictions_sha256);
    assert.equal(+r.files,split==='fleurs-test'?775:356);
    assert.ok(Math.abs(+r.wer_percent-100*r.word_errors/r.words)<1e-6);
    assert.ok(Math.abs(+r.cer_percent-100*r.character_errors/r.characters)<1e-6);
  }
});

test('every reported pause test uses the complete verified split',async()=>{
  const inputs=await rows('inputs'), quality=await rows('quality');
  assert.equal(inputs.filter(r=>!r.split.startsWith('train-')).length,8);
  const confirmation=inputs.filter(r=>r.split.startsWith('train-'));
  assert.equal(confirmation.length,8);
  for (const [code,count] of [['ru_ru',2562],['uk_ua',2810]]) {
    const parts=confirmation.filter(r=>r.locale===code);
    assert.deepEqual(parts.map(r=>r.split),['train-0','train-1','train-2','train-3']);
    assert.equal(parts.reduce((total,r)=>total+Number(r.clips),0),count);
    assert.equal(new Set(parts.map(r=>r.archive_sha256)).size,1);
  }
  assert.equal(new Set(inputs.map(r=>r.references_sha256)).size,inputs.length);
  for (const input of inputs) {
    sha(input.references_sha256);
    sha(input.archive_sha256);
    sha(input.mono_f32le_sha256);
    const selected=quality.filter(r=>r.locale===input.locale && r.split===input.split);
    const standard=selected.filter(r=>r.beam==='1' && r.dictionary_entries==='0');
    assert.equal(standard.length,1);
    for(const r of selected) {
      assert.equal(+r.energy_ms,['ru_ru','uk_ua'].includes(input.locale)?200:120);
      assert.equal(r.seconds,input.seconds);
      assert.equal(r.clips,input.clips);
      assert.equal(+r.word_errors,+r.substitutions + +r.insertions + +r.deletions);
      assert.ok(Math.abs(r.wer_percent-100*r.word_errors/r.words)<1e-6);
      assert.ok(Math.abs(r.cer_percent-100*r.char_errors/r.chars)<1e-6);
      sha(r.segments_sha256);
    }
  }
});

test('browser queue measurements preserve the output across all five input schedules',async()=>{
  const browser=await rows('browser');
  for(const device of ['M4-Pro','Win-4090']) {
    const inputs=browser.filter(r=>r.device===device && r.series==='full-input');
    assert.deepEqual(inputs.map(r=>r.mode).sort(),['bandwidth','fast','mixed','paced','stall']);
    assert.equal(new Set(inputs.map(r=>r.segments_sha256)).size,1);
    for(const row of inputs) {
      assert.deepEqual([+row.seconds,+row.runs],[300,9]);
      assert.ok(+row.peak_reads<=2);
    }
  }

  for(const row of browser) {
    sha(row.segments_sha256);
    for(const series of ['elapsed_runs_ms','compute_runs_ms','first_runs_ms','second_runs_ms']) {
      const samples=numbers(row[series]);
      assert.equal(samples.length,+row.runs);
      assert.ok(samples.every(x=>x>0));
    }
  }
});
