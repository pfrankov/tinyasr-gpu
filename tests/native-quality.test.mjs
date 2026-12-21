import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {reportTable} from './report-table.mjs';

const hash=/^[0-9a-f]{64}$/;

test('native review report includes every control, including regressions',async()=>{
  const rows=await reportTable('native-quality');
  const groups={'Russian book':1,'ru-dev':1,'ru-test':1,'en-dev':1,'en-test':1,AMI:10,clean:87,other:90};
  assert.equal(new Set(rows.map(r=>r.id)).size,192);
  assert.equal(rows.length,192);
  let words=0,previous=0,improve=0,better=0,worse=0,seconds=0;
  for(const row of rows){
    groups[row.group]--;
    assert.match(row.audio_sha256,hash);
    assert.ok(+row.words>0 && +row.seconds>0);
    for(const mode of ['previous','improve']){
      assert.match(row[mode+'_text_sha256'],hash);
      const count=Number(row[mode+'_edits']);
      assert.ok(Number.isInteger(count) && count>=0);
      assert.ok(Math.abs(100*count/row.words-row[mode+'_wer'])<=.00005);
    }
    seconds+=+row.seconds;
    words+=+row.words;
    previous+=+row.previous_edits;
    improve+=+row.improve_edits;
    better+=Number(+row.previous_edits>+row.improve_edits);
    worse+=Number(+row.previous_edits<+row.improve_edits);
  }
  assert.deepEqual(new Set(Object.values(groups)),new Set([0]));
  assert.deepEqual([words,previous,improve,better,worse,(seconds/3600).toFixed(2)],[204022,25175,24619,104,63,'23.19']);
});

test('every catalog language matches the same short input on native CPU, CUDA and browser Improve',async()=>{
  const packages=JSON.parse(await readFile('native/tinyasr_cuda/checkpoint.json')).models;
  const browser=new Map((await reportTable('file-windows/language-samples')).map(r=>[r.language,r]));
  const rows=await reportTable('native-samples');
  const languages=packages.flatMap(p=>p.languages);
  assert.deepEqual(rows.map(r=>r.language).sort(),languages.sort());
  for(const {language,seconds,characters,cpu_sha256,cuda_sha256} of rows){
    assert.ok(+seconds>0 && +characters>0);
    assert.match(cpu_sha256,hash);
    assert.equal(cpu_sha256,cuda_sha256,language);
    assert.equal(cuda_sha256,browser.get(language).improved_text_sha256,language);
  }
});
