import test from 'node:test';
import assert from 'node:assert/strict';
import {reportTable} from './report-table.mjs';

const total=(rows,key)=>rows.reduce((n,r)=>n+Number(r[key]),0);
const rows=name=>reportTable('ranking/'+name);

test('ranking comparisons cover the same recordings and exclude training and stress inputs',async()=>{
  const [quality,training,runs]=await Promise.all(['quality','train','verification'].map(rows));
  const inputs=[...quality,...training].map(r=>r.input_sha256);
  assert.equal(new Set(inputs).size,inputs.length);
  for (const sha of inputs) assert.match(sha,/^[a-f0-9]{64}$/);
  assert.equal(total(training,'files'),7974);
  assert.equal(quality.length,runs.length);
  for (const r of quality) {
    const result=runs.find(x=>x.data===r.data);
    assert.equal(r.files,result.files);
    assert.equal(r.windows,result.windows);
    assert.ok(Number(result.ranked)<=Number(r.windows));
    assert.ok(Number(r.candidates)<=3*Number(r.windows));
    assert.ok(Number(r.better)+Number(r.worse)<=Number(r.files));
    assert.equal(Number(r.current_empty),0);
  }
  const natural=quality.filter(r=>!/^Terms-|^Repetitions$/.test(r.data));
  const keys=['files','words','previous_errors','dictionary_errors','context_errors',
    'memory_errors','model_errors','current_errors','better','worse'];
  assert.deepEqual(keys.map(key=>total(natural,key)),[4102,187067,23515,23513,23513,23512,23403,23400,122,15]);
});

test('timed ranking runs preserve the first pass and separate repeat clicks',async()=>{
  const runs=await rows('runs');
  assert.equal(runs.length,32);
  for (const code of ['ru','en']) {
    const group=runs.filter(x=>x.language===code);
    assert.equal(new Set(group.map(r=>r.first_sha256)).size,1);
    for (const build of ['before','after']) {
      const sample=group.filter(r=>r.build===build);
      assert.equal(new Set(sample.map(r=>r.beam4_sha256)).size,1);
      assert.deepEqual(sample.map(r=>r.pair+'-'+r.repeat),['1-0','1-1','2-0','2-1','3-0','3-1','4-0','4-1']);
      for (const r of sample) {
        assert.equal(Number(r.duration_s),3600);
        assert.ok(+r.compute_ms>0 && +r.compute_ms<=+r.sdk_ms && +r.sdk_ms<=+r.action_ms);
      }
    }
  }
  const network=await rows('downloads');
  assert.equal(new Set(network.map(x=>x.hash)).size,1);
  for (const r of network)
    assert.equal(+r.requests,r.cache==='saved'?0:r.site==='candidate'?6:5);
});
