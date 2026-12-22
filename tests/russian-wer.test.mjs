import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {reportTable} from './report-table.mjs';

test('Russian WER uses the same 775 independent clips on one native Metal device',async()=>{
  const rows=await reportTable('russian-wer');
  const controls=JSON.parse(await readFile('scripts/demo-native/metal-controls.json','utf8'));
  const weights=new Map([
    ['TinyASR',JSON.parse(await readFile('docs/cuda-compute.json','utf8')).model_sha256],
    ['Whisper large-v3-turbo',controls['whisper-turbo'].weights_sha256],
    ['Whisper tiny',controls['whisper-tiny'].weights_sha256],
    ['Parakeet TDT v3',controls.parakeet.weights_sha256]
  ]);
  assert.equal(new Set(weights.values()).size,4);
  const sets={fleurs:[775,15105],no_digits:[620,11751],digits:[155,3354]};
  const engines=new Map([
    ['TinyASR','WhisperServer'],['Whisper large-v3-turbo','whisper.cpp'],
    ['Whisper tiny','whisper.cpp'],['Parakeet TDT v3','parakeet.cpp']
  ]);
  const byModel=new Map();
  for (const row of rows) {
    assert.ok(engines.has(row.model));
    assert.equal(row.gpu,'Apple M4 Pro');
    assert.match(row.weights_sha256,/^[a-f0-9]{64}$/);
    assert.equal(row.weights_sha256,weights.get(row.model));
    assert.equal(row.engine,engines.get(row.model)+' · Metal');
    assert.match(row.transcript_sha256,/^[a-f0-9]{64}$/);
    assert.deepEqual([+row.units,+row.reference_words],sets[row.dataset]);
    assert.equal(+row.errors,+row.substitutions+Number(row.deletions)+Number(row.insertions));
    assert.ok(Math.abs(100*row.errors/row.reference_words-row.wer_percent)<1e-6);
    if (!byModel.has(row.model)) byModel.set(row.model,{});
    const scores=byModel.get(row.model);
    assert.equal(scores[row.dataset],undefined);
    scores[row.dataset]=row;
  }
  const readme=await readFile('README.md','utf8');
  assert.match(readme,/docs\/verification\.md#russian-asr-comparison/);
  const report=await readFile('docs/verification.md','utf8');
  const section=report.split('## Russian ASR comparison\n')[1].split('\n##')[0];
  const [header,,...table]=section.split('\n').filter(s=>s.startsWith('|'));
  assert.equal(header,'| Native engine and model | Edits | WER |');
  assert.equal(byModel.size,engines.size);
  assert.equal(table.length,byModel.size);
  for (const [model,{fleurs:f,no_digits,digits}] of byModel) {
    for (const key of ['errors','substitutions','deletions','insertions']) {
      assert.equal(+f[key],Number(no_digits[key])+Number(digits[key]));
    }
    assert.equal(f.configuration,digits.configuration);
    assert.equal(f.configuration,no_digits.configuration);
    const row=[engines.get(model)+' · '+model,Number(f.errors).toLocaleString('en-US'),
      (100*f.errors/f.reference_words).toFixed(2)+'%'];
    assert.ok(table.includes('| '+row.join(' | ')+' |'),model);
  }
});
