import test from 'node:test';
import assert from 'node:assert/strict';
import {reportTable} from './report-table.mjs';
import {rankModelFor} from '../web/rank-models.js';

const total=(rows,key)=>rows.reduce((n,r)=>n+Number(r[key]),0);
const rows=name=>reportTable('ranking/'+name);

test('first-pass quality keeps the five language tests separate from selection and repetition controls',async()=>{
  const [all,training]=await Promise.all(['first-pass-quality','train'].map(rows));
  const inputs=all.concat(training).map(r=>r.input_sha256);
  assert.equal(new Set(inputs).size,inputs.length);
  for (const row of all) {
    for (const key of ['input_sha256','before_sha256','after_sha256']) assert.match(row[key],/^[a-f0-9]{64}$/);
    assert.ok(+row.better + +row.worse <= +row.files);
    assert.ok(+row.reranked <= +row.windows && +row.rank_ms>0);
  }
  const tests=all.filter(r=>r.group==='test');
  assert.deepEqual(tests.map(r=>r.data).sort(),['de_de-test','en_us-test','fr_fr-test','ru_ru-test','uk_ua-test']);
  assert.deepEqual(['files','words','before_errors','after_errors','beam4_errors','improve_errors','better','worse'].map(k=>total(tests,k)),
    [3710,80765,6484,6364,5898,5896,124,5]);
  const variants=await rows('word-tables');
  const release=variants.find(r=>r.bits_per_entry==='16' && r.probes==='10');
  assert.equal(total(tests,'after_errors'),+release.test_word_errors);
  assert.equal(total(tests,'improve_errors'),+release.improve_word_errors);
  assert.deepEqual(['test','long','meetings','dev','control'].map(g=>total(all.filter(r=>r.group===g),'files')),
    [3710,193,10,1727,130]);
});

test('SDK timing pairs cover each order with identical transcript hashes within each mode',async()=>{
  const data=await rows('first-pass-runs');
  assert.equal(data.length,224);
  const slot={before:'A',ranked:'F',beam4:'W'};
  for (const language of ['ru','en']) for (const [mode,code] of Object.entries(slot)) {
    const sample=data.filter(row=>row.language===language && row.mode===mode);
    assert.equal(new Set(sample.map(r=>r.text_sha256)).size,1);
    assert.equal(new Set(sample.map(r=>r.errors)).size,1);
    for (const [device,backend] of [['M4-Pro','WebGPU'],['RTX-4090','WebGPU'],['M4-Pro','CPU']]) {
      const group=sample.filter(r=>r.device===device && r.backend===backend);
      const gpu=backend==='WebGPU';
      assert.equal(group.length,gpu?18:mode==='beam4'?0:2);
      if (!group.length) continue;
      assert.equal(new Set(group.map(r=>r.order)).size,gpu?6:2);
      assert.equal(new Set(group.map(r=>r.order+'-'+r.run)).size,group.length);
      assert.equal(new Set(group.map(r=>r.segments_sha256)).size,1);
      for (const row of group) {
        assert.equal(row.order[+row.position-1],code);
        assert.equal(+row.duration_s,3600);
        assert.equal(+row.windows,language==='ru'?279:273);
        assert.equal(+row.words,language==='ru'?8541:9315);
        assert.ok(+row.first_text_ms>0 && +row.compute_ms>0 && +row.compute_ms<=+row.total_ms);
      }
    }
  }
});

test('published tables match the selected experiment and startup reuses every model',async()=>{
  const [versions,startup]=await Promise.all(['word-tables','first-pass-startup'].map(rows));
  const chosen=versions.find(r=>r.bits_per_entry==='16' && r.probes==='10');
  assert.equal(chosen.relative_vocabulary_pct,'125');
  for (const code of ['ru','en','fr','de','uk']) {
    const column=code==='ru'?'ru_bytes':['en','fr'].includes(code)?'en_fr_bytes':'de_uk_bytes';
    assert.equal(+chosen[column],rankModelFor(code).size);
  }
  assert.equal(startup.length,32);
  for(const lang of ['ru','en']) for(const mode of ['base','ranked']) {
    const group=startup.filter(r=>r.language===lang && r.mode===mode);
    assert.equal(new Set(group.map(r=>r.document_sha256)).size,1);
    assert.equal(new Set(group.map(r=>r.round+'-'+r.cache)).size,8);
    for (const r of group) {
      assert.equal(+r.requests,r.cache==='empty'?6:0);
      assert.ok(+r.first_ms<=+r.text_ms && +r.text_ms<=+r.speakers_ready_ms);
    }
  }
});

test('audiobook checks keep both LibriSpeech test sets and all chapter references',async()=>{
  const chapters=await rows('first-pass-books');
  assert.deepEqual(chapters.map(r=>r.data),['LibriSpeech-test-clean','LibriSpeech-test-other']);
  const keys=['chapters','words','before_errors','ranked_errors','beam4_errors','improved_errors','better','worse'];
  assert.deepEqual(keys.map(k=>total(chapters,k)),[177,106141,7209,7145,6718,6706,54,3]);
  for (const r of chapters) for (const key of ['input','before','ranked','beam4','improved'])
    assert.match(r[key+'_sha256'],/^[a-f0-9]{64}$/);
});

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
