import assert from 'node:assert/strict';
import test from 'node:test';
import { reportTable } from './report-table.mjs';

const rows = name => reportTable('optimization/' + name);
const numbers = value => value.split(' ').map(Number);
const sha = value => assert.match(value, /^[a-f0-9]{64}$/);

test('the CUDA comparisons cover the same input and preserve each stream',async()=>{
  const streams = await rows('cuda-stream');
  const selected = streams.filter(r=>r.series==='release');
  assert.equal(selected.length,8);
  for (const n of [1,8,32,128]) {
    const pair = selected.filter(r=>+r.streams===n);
    assert.deepEqual(pair.map(r=>r.version),['base','packed']);
    for (const field of ['steps','audio_s_per_stream','repeats','text_sha256','probe_token_sha256'])
      assert.equal(pair[0][field],pair[1][field]);
  }
  for (const r of streams) {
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
  assert.equal(cli.length,6);
  assert.equal(new Set(cli.map(r=>r.output_sha256)).size,1);
  for (const r of cli) {
    sha(r.output_sha256);
    assert.equal(+r.audio_s,3600);
    assert.ok(Math.abs(r.x*r.sec-3600)<1e-6);
  }
  const quality=await rows('cuda-quality');
  for (const mode of ['stream','files']) for (const split of ['fleurs-dev','fleurs-test']) {
    const pair=quality.filter(r=>r.mode===mode && r.split===split);
    assert.equal(pair.length,2);
    sha(pair[0].predictions_sha256);
    assert.equal(pair[0].predictions_sha256,pair[1].predictions_sha256);
  }
});

test('every reported pause comparison uses the complete verified split',async()=>{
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
    const pair=quality.filter(r=>r.experiment==='selected' && r.locale===input.locale &&
      r.split===input.split && r.beam==='1' && r.dictionary_entries==='0');
    assert.deepEqual(pair.map(r=>r.variant),['before','after']);
    const [a,b]=pair;
    if (!['ru_ru','uk_ua'].includes(input.locale)) assert.equal(a.segments_sha256,b.segments_sha256);
    for (const [rate,delta,lower,upper] of [
      ['wer_percent','wer_delta_pp','lo95_pp','hi95_pp'],
      ['cer_percent','cer_delta_pp','lo95_cer_pp','hi95_cer_pp']
    ]) {
      assert.ok(Math.abs(b[rate]-a[rate]-b[delta])<0.000002);
      assert.ok(b[lower] && b[upper] && +b[lower]<=+b[upper]);
    }
    for(const r of pair) {
      assert.equal(r.seconds,input.seconds);
      assert.equal(r.clips,input.clips);
      assert.equal(+r.word_errors,+r.substitutions + +r.insertions + +r.deletions);
      assert.ok(Math.abs(r.wer_percent-100*r.word_errors/r.words)<1e-6);
      assert.ok(Math.abs(r.cer_percent-100*r.char_errors/r.chars)<1e-6);
      sha(r.segments_sha256);
    }
  }
});

test('browser runs keep paired timing samples and identical outputs for queue-only changes',async()=>{
  const browser=await rows('browser');
  for(const device of ['M4-Pro','Win-4090']) {
    for(const mode of ['fast','stall','paced','bandwidth','mixed']) {
      const pair=browser.filter(r=>r.device===device && r.series==='input' && r.mode===mode);
      assert.deepEqual(pair.map(r=>r.version),['before','after']);
      assert.equal(pair[0].segments_sha256,pair[1].segments_sha256);
      assert.equal(pair[0].pairs,pair[1].pairs);
      assert.equal(pair[0].seconds,pair[1].seconds);
      assert.ok(+pair[1].peak_reads<=2);
    }
  }
  for(const row of browser) {
    sha(row.segments_sha256);
    for(const series of ['elapsed_runs_ms','compute_runs_ms','first_runs_ms','second_runs_ms']) {
      const samples=numbers(row[series]);
      assert.equal(samples.length,+row.pairs);
      assert.ok(samples.every(x=>x>0));
    }
  }
});
