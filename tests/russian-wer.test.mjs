import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {reportTable} from './report-table.mjs';

test('README Russian WER matches the measured errors and reference lengths', async () => {
  const rows=await reportTable('russian-wer');
  const sets={fleurs:[775,15105],hour:[1,7603],no_digits:[620,11751],digits:[155,3354]};
  const byModel=new Map();
  for (const row of rows) {
    assert.deepEqual([+row.units,+row.reference_words],sets[row.dataset]);
    assert.equal(Number(row.errors),Number(row.substitutions)+Number(row.deletions)+Number(row.insertions));
    const rate=100*row.errors/row.reference_words;
    assert.ok(Math.abs(rate-row.wer_percent)<1e-6);
    const key=row.model+' | '+row.configuration;
    if (!byModel.has(key)) byModel.set(key,{});
    const scores=byModel.get(key);
    assert.equal(scores[row.dataset],undefined);
    scores[row.dataset]=row;
  }

  const readme=await readFile('README.md','utf8');
  const section=readme.split('### Russian word error rate\n')[1].split('\n##')[0];
  const [header,,...table]=section.split('\n').filter(s=>s.startsWith('|')).map(s=>s.replaceAll('**',''));
  assert.equal(header,'| Model | Configuration | FLEURS | One-hour demo |');
  const percent=row=>(100*row.errors/row.reference_words).toFixed(2)+'%';
  assert.equal(byModel.size,12);
  assert.equal(table.length,byModel.size);
  for (const [key,{fleurs,hour,no_digits,digits}] of byModel) {
    assert.equal(Number(fleurs.errors),Number(no_digits.errors)+Number(digits.errors));
    const entry='| '+key+' | '+percent(fleurs)+' | '+percent(hour)+' |';
    assert.ok(table.includes(entry),entry);
  }
});
