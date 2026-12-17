import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

// Both files contain plain identifiers and numbers. Keep the evidence for a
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
