import assert from 'node:assert/strict';
import test from 'node:test';
import {reportTable} from './report-table.mjs';

const sum=(rows,key)=>rows.reduce((n,r)=>n+Number(r[key]),0);
const digests=(rows,key)=>new Set(rows.map(r=>r[key]));

test('the Improve comparison accounts for every file, word and selected window',async()=>{
  const rows=await reportTable('improve/quality');
  assert.equal(digests(rows,'input_sha256').size,rows.length);
  for (const row of rows) {
    assert.match(row.input_sha256,/^[a-f0-9]{64}$/);
    assert.equal(+row.files,+row.better + +row.tied + +row.worse);
    assert.ok(+row.selected_first_windows<=+row.total_windows);
    if (+row.selected_first_windows===0) {
      assert.equal(row.audio_word_errors,row.current_word_errors);
      assert.equal(row.audio_char_errors,row.current_char_errors);
    }
  }
  const totals=['files','words','first_word_errors','previous_word_errors','audio_word_errors',
    'current_word_errors','selected_first_windows','total_windows'].map(key=>sum(rows,key));
  assert.deepEqual(totals,[9464,243066,17939,16768,16665,16618,15,12882]);
});

test('hourly Improve timings alternate builds and keep the original transcription fixed',async()=>{
  const runs=await reportTable('improve/runs');
  for (const language of ['ru','en']) {
    const rows=runs.filter(r=>r.language===language);
    assert.equal(digests(rows,'first_sha256').size,1);
    for (const build of ['before','after'])
      assert.equal(digests(rows.filter(r=>r.build===build),'beam4_sha256').size,1);
    for (let pair=1;pair<=4;pair++) {
      const attempts=rows.filter(r=>+r.pair===pair);
      const order=pair%2?['before','after']:['after','before'];
      assert.deepEqual(attempts.map(r=>r.build),order.flatMap(b=>[b,b]));
      assert.deepEqual(attempts.map(r=>+r.repeat),[0,1,0,1]);
      for (const r of attempts) {
        assert.equal(+r.audio_s,3600);
        assert.ok(+r.model_ms>0 && +r.model_ms<=+r.call_ms && +r.call_ms<=+r.action_ms);
      }
    }
  }
});
