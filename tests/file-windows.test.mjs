import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reportTable} from './report-table.mjs';

const files=await reportTable('file-windows/recordings');
const sum=(key,rows=files)=>rows.reduce((n,r)=>n+Number(r[key]),0);

test('all window comparisons use the same 218 recordings and reference counts',async()=>{
  assert.equal(files.length,218);
  assert.equal(new Set(files.map(r=>r.id)).size,218);
  assert.equal(sum('words'),401313);
  assert.equal(sum('chars'),1851626);
  assert.equal(Math.round(sum('seconds')),175354);
  assert.deepEqual(['file_windows','review_windows','exceed20','changed'].map(k=>sum(k)),
    [11769,10332,2916,32]);
  for(const row of files) {
    for(const [field,limit] of [['file_windows',20],['review_windows',24]])
      assert.ok(Number(row.seconds)<=Number(row[field])*limit);
    if (!Number(row.speaker_gaps)) {
      assert.equal(row.changed,'0');
      assert.equal(row.no_map,row.map);
    }
  }
  const cohort=group=>files.filter(f=>group==='all'||f.group===group||
    (group==='long' && ['books','fleurs'].includes(f.group)));
  const intervals=await reportTable('file-windows/intervals');
  assert.equal(intervals.length,24);
  for (const row of intervals) {
    const group=cohort(row.group);
    const delta=sum(row.variant,group)-sum(row.baseline,group);
    assert.equal(+row.words,sum('words',group));
    assert.equal(+row.delta,delta);
    assert.equal(+row.delta_pp,Number((100*delta/+row.words).toFixed(6)));
    assert.ok(+row.low<=+row.high);
  }
  for(const [key,total,characters,near,missing,repeated] of [
    ['first',57241,139509,11883,29957,53],
    ['improve',53917,130258,11071,28370,52]
  ]) {
    assert.deepEqual(['','_char_errors','_near','_deletions','_duplicates'].map(s=>sum(key+s)),
      [total,characters,near,missing,repeated]);
  }
  assert.equal(sum('no_map')-sum('map'),231);
  assert.equal(sum('map_unaligned')-sum('map'),22);
});

test('pause comparisons use the same nine joins and keep shortened-pause controls separate',async()=>{
  const policy=await reportTable('file-windows/pause-policy');
  const joins=files.filter(row=>row.group==='fleurs');
  assert.equal(joins.length,9);
  assert.equal(sum('file_boundary_change'),15);
  assert.equal(policy.length,5*2*joins.length);
  for(const stage of ['draft','middle','aligned','sustained','shipping']) {
    for(const pass of ['first','improve']) {
      const batch=policy.filter(r=>r.policy===stage && r.pass_type===pass);
      assert.equal(batch.length,9);
      assert.equal(sum('words',batch),107779);
      for(const file of joins) {
        const row=batch.find(r=>r.id===file.id);
        const draft=policy.find(r=>r.id===file.id && r.policy==='draft' && r.pass_type===pass);
        assert.equal(row.words,file.words);
        assert.equal(+row.delta_vs_draft,+row.errors-Number(draft.errors));
        if (stage==='shipping') assert.equal(row.errors,file[pass]);
      }
    }
  }
  const stress=await reportTable('file-windows/continuous-speech');
  assert.equal(stress.length,8);
  assert.deepEqual([...new Set(stress.map(r=>r.id))].sort(),['rapiden','rapidru']);
  for(const row of stress){
    assert.equal(row.words,files.find(r=>r.id===(row.id==='rapidru'?'test':'eng')).words);
    assert.equal(+row.wer,Number((100*row.errors/row.words).toFixed(6)));
    assert.equal(+row.cer,Number((100*row.char_errors/row.chars).toFixed(6)));
  }
});

test('paired clicks match the visible demo scores, including repeats after undo',async()=>{
  const clicks=await reportTable('file-windows/clicks');
  assert.equal(clicks.length,24);
  for(const device of ['mac','pc'])
    for(const language of ['ru','en'])for(const repeat of ['0','1']) {
      const subset=clicks.filter(row=>row.device===device &&
        row.language===language && row.repeat===repeat);
      assert.deepEqual(subset.map(row=>+row.pair).sort(),[1,2,3]);
      const file=files.find(f=>f.id===language);
      for(const r of subset) {
        assert.equal(r.words,file.words);
        assert.equal(r.first_errors,file.first);
        assert.equal(r.improved_errors,file.improve);
        assert.ok(+r.first_ms>0 && +r.first_ms<=+r.first_sdk_ms+1);
        assert.ok(+r.improved_ms>0 && +r.improved_ms<=+r.improved_sdk_ms+1);
        assert.ok(+r.click_ms>=+r.improved_sdk_ms-1);
      }
    }
});

test('live input runs use the same PCM and separate timing from workload',async()=>{
  const data=await reportTable('file-windows/microphone');
  const groups=Map.groupBy(data,r=>r.device+'/'+r.backend);
  assert.deepEqual([...groups.keys()].sort(),['mac/cpu','mac/webgpu','pc/cpu','pc/webgpu']);
  for (const [key,runs] of groups) {
    assert.equal(runs.length,12,key);
    for (const lang of ['ru','en']) {
      const rows=runs.filter(r=>r.language===lang);
      assert.equal(rows.length,6);
      assert.equal(new Set(rows.map(r=>r.input)).size,1);
      const delays=rows.filter(r=>r.phase==='delay');
      assert.equal(new Set(delays.map(r=>r.indices)).size,1,'different matched positions');
      const positions=delays[0].indices.split('|').map(Number);
      assert.equal(positions.length,+delays[0].matched);
      assert.ok(positions.every((n,i)=>Number.isInteger(n) && n>=0 &&
        n<+delays[0].reference && (!i || n>positions[i-1])));
      assert.equal(new Set(rows.map(r=>r.output)).size,1);
      for(const phase of ['delay','load']) {
        const pair=rows.filter(r=>r.phase===phase);
        assert.deepEqual(pair.map(r=>+r.pair).sort(),[1,2,3]);
        for(const row of pair){
          assert.equal(+row.duration_ms,lang==='ru'?40200:48000);
          if(phase==='load') {
            assert.ok(+row.cpu_ms>0 && !row.first_ms && !row.stable_ms);
            if(row.backend==='webgpu')assert.ok(+row.gpu_ms>0 && +row.workgroups>0);
          } else {
            assert.equal(+row.matched,lang==='ru'?75:102);
            const first=row.first_ms.split('|').map(Number);
            const stable=row.stable_ms.split('|').map(Number);
            assert.equal(first.length,+row.matched);
            assert.equal(stable.length,first.length);
            assert.ok(first.every((t,i)=>t>=0 && stable[i]>=t));
            assert.ok(!row.cpu_ms && !row.gpu_ms);
          }
        }
      }
    }
    const times=runs.filter(r=>r.phase==='delay')
      .flatMap(r=>r.first_ms.split('|').map(Number)).sort((a,b)=>a-b);
    assert.equal(times.length,531);
    const reported={'mac/webgpu':[156,512],'mac/cpu':[442,997],
      'pc/webgpu':[234,626],'pc/cpu':[605,1519]};
    assert.deepEqual([times[265],times[Math.ceil(.9*times.length)-1]],reported[key]);
    assert.ok(sum('cpu_ms',runs)>0);
    if (key.endsWith('webgpu')) assert.ok(sum('gpu_ms',runs)>0);
  }
});

test('the batch and UI checks cover all language slots and bound pending GPU work',async()=>{
  const samples=await reportTable('file-windows/language-samples');
  const checkpoint=new URL('../native/tinyasr_cuda/checkpoint.json',import.meta.url);
  const {models}=JSON.parse(await readFile(checkpoint,'utf8'));
  const codes=models.flatMap(m=>m.languages.map(code=>[code,m.name]));
  assert.deepEqual(samples.map(r=>[r.language,r.pack]),codes);
  assert.equal(new Set(samples.map(r=>r.sha256)).size,74);
  for(const r of samples){
    assert.ok(+r.batch_size>0 && +r.batch_size<=96);
    assert.ok(+r.max_dispatches>0 && +r.max_dispatches<=8);
    assert.equal(+r.max_outstanding,1);
    for(const hash of [r.sha256,r.first_text_sha256,r.improved_text_sha256])
      assert.match(hash,/^[a-f0-9]{64}$/);
  }
  const sources=await reportTable('file-windows/extra-audio');
  for(const r of samples.filter(r=>r.source.startsWith('extra/')))
    assert.ok(sources.some(item=>item.sample_sha256===r.sha256));
});
