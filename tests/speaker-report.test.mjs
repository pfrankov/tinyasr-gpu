import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

// Both files contain plain identifiers and numbers. Keep the evidence for a
// run separate from the rounded display values in the report.
async function rows(key) {
  const url = new URL('../docs/diarization-' + key + '.csv', import.meta.url);
  const [header, ...lines] = (await readFile(url, 'utf8')).trim().split(/\r?\n/);
  const fields = header.split(',');
  return lines.map(line => {
    const values = line.split(',');
    assert.equal(values.length, fields.length);
    return Object.fromEntries(fields.map((field, i) => [field, values[i]]));
  });
}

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
