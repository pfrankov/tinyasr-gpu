import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

// The files contain plain identifiers and numbers. Keep the evidence for a
// run separate from the rounded display values in the report.
async function rows(key, prefix = 'diarization') {
  const url = new URL('../docs/' + prefix + '-' + key + '.csv', import.meta.url);
  const [header, ...lines] = (await readFile(url, 'utf8')).trim().split(/\r?\n/);
  const fields = header.split(',');
  return lines.map(line => {
    const values = line.split(',');
    assert.equal(values.length, fields.length);
    return Object.fromEntries(fields.map((field, i) => [field, values[i]]));
  });
}

test('file startup pairs cover fresh and saved weights with identical timed speaker text', async () => {
  const pairs = new Map(), digests = new Map(), browsers = new Map();
  for (const r of await rows('runs','startup')) {
    assert.ok(['win32','darwin'].includes(r.platform));
    assert.ok(['ru','en'].includes(r.code));
    assert.ok(['empty','saved'].includes(r.cache));
    assert.match(r.hash,/^[a-f0-9]{64}$/);
    if (digests.has(r.code)) assert.equal(r.hash,digests.get(r.code));
    digests.set(r.code,r.hash);
    if (browsers.has(r.platform)) assert.equal(r.browser,browsers.get(r.platform));
    browsers.set(r.platform,r.browser);
    assert.equal(+r.paragraphs,r.code==='ru'?277:274);
    assert.equal(r.hit,r.code==='ru'?'57:56':'12:38');
    assert.equal(+r.requests,r.cache==='empty'?5:0);
    assert.ok(+r.firstMs>0 && +r.firstMs<=+r.textMs && +r.textMs<=+r.readyMs && +r.searchMs>0);
    assert.ok(Math.abs(+r.selectionMs + +r.readyMs - +r.wallMs)<0.2);
    const key=[r.platform,r.code,r.leadMs,r.mbps,r.pair].join('/');
    const runs=pairs.get(key)??[];
    runs.push(r.site+'-'+r.cache);
    pairs.set(key,runs);
  }
  for (const os of ['win32','darwin']) {
    for (const [profile,n] of [['ru/3000/100',4],['ru/0/100',4],['en/3000/100',2],['ru/3000/40',2],['ru/3000/1000',4]]) {
      for (let i=1;i<=n;i++) {
        const order=['baseline-empty','baseline-saved','candidate-empty','candidate-saved'];
        assert.deepEqual(pairs.get([os,profile,i].join('/')),i%2?order:order.slice(2).concat(order.slice(0,2)));
      }
    }
  }
  assert.equal(pairs.size,32);
});

test('each browser comparison preserves the transcript, timing, turns and exported text', async () => {
  const builds = new Map(), recordings = new Map(), groups = new Map();
  for (const r of await rows('runs','web')) {
    const group = [r.device,r.chrome,r.file,r.asr_backend,r.mode].join('/');
    const counts = groups.get(group) ?? {before:0,after:0,expected:r.asr_backend==='CPU'?2:5};
    counts[r.build==='optimized' ? 'after' : 'before']++;
    groups.set(group,counts);
    assert.match(r.module_sha256,/^[a-f0-9]{64}$/);
    if (builds.has(r.build)) assert.equal(r.module_sha256,builds.get(r.build));
    builds.set(r.build,r.module_sha256);
    const digests = [r.input_sha256,r.text_sha256,r.timing_sha256];
    if (r.mode==='joint') {
      digests.push(r.turns_sha256);
      assert.equal(r.asr_backend,r.voice_backend);
      assert.equal(+r.speakers,r.language==='ru'?1:2);
      assert.ok(+r.voice_compute_ms>0 && +r.voice_compute_ms<=+r.total_ms+1);
      assert.ok(+r.first_voice_ms>0 && +r.first_voice_ms<=+r.total_ms+1);
      assert.ok(+r.twenty_ms<=+r.asr_done_ms && +r.asr_done_ms<=+r.total_ms+1);
      if (r.file.endsWith('.mp4')) {
        assert.ok(Math.max(+r.first_voice_ms,+r.twenty_ms)<+r.soundtrack_ms);
        assert.ok(+r.soundtrack_ms<=+r.total_ms+1);
      }
    }
    for (const digest of digests) assert.match(digest,/^[a-f0-9]{64}$/);
    if (recordings.has(group)) assert.deepEqual(digests,recordings.get(group));
    recordings.set(group,digests);
    assert.ok(+r.first_text_ms>0 && +r.first_text_ms<=+r.seven_ms && +r.seven_ms<=+r.twenty_ms);
    assert.ok(+r.asr_compute_ms>0 && +r.asr_compute_ms<=+r.asr_elapsed_ms+1 && +r.asr_elapsed_ms<=+r.total_ms+1);
    assert.ok(Math.abs(1000*r.audio_s/r.asr_compute_ms - r.model_realtime_x)<.002);
  }
  assert.equal(new Set(builds.values()).size,2);
  assert.equal(groups.size,14);
  for (const [key,{before,after,expected}] of groups) {
    assert.equal(before,expected,key);
    assert.equal(after,before,key);
  }
  const exports = new Map(), app = new Map();
  for (const r of await rows('ui','web')) {
    const key = [r.device,r.language,r.build,r.lead_ms,r.reused].join('/');
    app.set(key,(app.get(key) ?? 0)+1);
    assert.ok(+r.first_row_ms<=+r.seven_rows_ms && +r.seven_rows_ms<=+r.twenty_rows_ms);
    assert.ok(+r.twenty_rows_ms<=+r.new_file_ms && +r.new_file_ms<=+r.finished_ms);
    assert.ok(+r.focus_before_click_ms>=+r.lead_ms-1);
    assert.match(r.txt_sha256,/^[a-f0-9]{64}$/);
    if (exports.has(r.language)) assert.equal(r.txt_sha256,exports.get(r.language));
    exports.set(r.language,r.txt_sha256);
  }
  assert.equal(exports.size,2);
  assert.equal(app.size,32);
  for (const count of app.values()) assert.equal(count,3);
});

test('search percentiles can be recomputed independently per browser and language', async () => {
  const series = new Map();
  for (const r of await rows('search','web')) {
    const key = [r.device,r.chrome,r.language,r.build,r.series].join('/');
    const prior = series.get(key);
    assert.equal(+r.rank,prior ? +prior.rank+1 : 1);
    assert.ok(+r.latency_ms>0 && (!prior || +r.latency_ms>=+prior.latency_ms));
    series.set(key,r);
  }
  assert.equal(series.size,16);
  for (const r of series.values()) assert.equal(+r.rank,r.language==='ru'?95:90);
  const restarts = new Map();
  for (const r of await rows('search-start','web')) {
    const key = [r.device,r.chrome,r.language,r.build,r.series].join('/');
    assert.ok(series.has(key));
    assert.ok(+r.latency_ms>0 && +r.focus_ms>=+r.lead_ms-1);
    assert.equal(r.first_hit,r.language==='ru'?'57:56':'12:38');
    const leads = restarts.get(key) ?? [];
    leads.push(+r.lead_ms);
    restarts.set(key,leads);
  }
  assert.equal(restarts.size,series.size);
  for (const leads of restarts.values()) assert.deepEqual(leads,[0,300,300,0,0,300]);
});

test('joint processing starts on partial audio and reproduces the reference speaker intervals', async () => {
  const baseline = new Map(
    (await rows('quality')).filter(r => r.split === 'held').map(r => [r.recording, r])
  );
  const quality = await rows('quality', 'combined');
  assert.equal(quality.length, 12);
  for (const item of quality) {
    const ref = baseline.get(item.recording);
    assert.equal(item.rttm_sha256, ref.rttm_sha256);
    assert.equal(item.reference_speakers, ref.reference_speakers);
    if (item.format === 'wav') assert.equal(item.turns_sha256, ref.turns_sha256);
    const errors = +item.miss_s + +item.false_alarm_s + +item.confusion_s;
    assert.ok(Math.abs((100 * errors) / item.speech_s - item.der_percent) < 0.00001);
  }
  const known = new Map();
  const runs = await rows('runs', 'combined');
  assert.equal(runs.filter(r => r.series === 'joint').length, 22);
  assert.equal(runs.filter(r => r.series === 'review').length, 10);
  const timing=new Map();
  for (const item of runs) {
    const fingerprints = [item.input_sha256, item.text_sha256, item.turns_sha256];
    for (const hash of fingerprints) assert.match(hash, /^[0-9a-f]{64}$/);
    if (known.has(item.file)) assert.deepEqual(fingerprints, known.get(item.file));
    known.set(item.file, fingerprints);
    const key=item.file + '/' + item.asr_backend;
    if (timing.has(key)) assert.equal(item.timing_sha256,timing.get(key));
    timing.set(key,item.timing_sha256);
    assert.ok(+item.asr_compute_ms > 0 && +item.voice_compute_ms > 0);
    assert.ok(+item.total_ms >= Math.max(+item.asr_compute_ms, +item.voice_compute_ms));
    if (item.file.endsWith('.mp4')) {
      assert.ok(+item.first_text_ms < +item.soundtrack_ms);
      assert.ok(+item.first_voice_ms < +item.soundtrack_ms);
      assert.ok(+item.soundtrack_ms < +item.total_ms);
    }
    assert.equal(+item.speakers, item.file === 'example.opus' ? 1 : 2);
  }
});

test('reported speaker runs agree across devices and exclude setup from the rate', async () => {
  const digests = new Map();
  const seen = new Set();
  for (const row of await rows('runs')) {
    const id = [row.device, row.browser, row.backend, row.recording, row.run].join('/');
    assert.ok(!seen.has(id), id);
    seen.add(id);
    assert.ok(+row.analysis_ms > 0 && +row.pipeline_ms >= +row.analysis_ms - 1);
    assert.ok(+row.sdk_ms >= +row.pipeline_ms - 1);
    assert.ok(Math.abs((row.audio_s * 1000) / row.analysis_ms - row.realtime_x) < 0.0001);
    assert.match(row.turns_sha256, /^[0-9a-f]{64}$/);
    if (digests.has(row.recording)) assert.equal(row.turns_sha256, digests.get(row.recording));
    digests.set(row.recording, row.turns_sha256);
  }
  const quality = await rows('quality');
  const hour = quality.find(row => row.recording === 'IN1014-1h');
  assert.equal(hour.turns_sha256, digests.get('AMI IN1014 60-3660'));
  assert.equal(new Set(quality.map(row => row.recording)).size, quality.length);
  for (const row of quality) {
    assert.match(row.rttm_sha256, /^[0-9a-f]{64}$/);
    const errors = +row.miss_s + +row.false_alarm_s + +row.confusion_s;
    assert.ok(Math.abs((100 * errors) / row.speech_s - row.der_percent) < 0.00001, row.recording);
  }
});
