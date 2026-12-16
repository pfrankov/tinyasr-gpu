// The first run fetches the model only when absent.
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);
const binary = process.argv[2] || 'target/release/tinyasr';
const sample = 'tests/fixtures/ru.wav';
const expected = 'Стоит уделить полчаса и прогуляться по необычной деревне.';
const temp = await mkdtemp(join(tmpdir(), 'tinyasr-'));
try {
  const catalogue=await run(binary,['--list-languages']);
  assert.equal(catalogue.stdout.trim().split('\n').length,37);
  assert.match(catalogue.stdout,/en, ru, uk · en-ru-uk.tzf/);
  const {stdout} = await run(binary,['--backend','cpu','--jsonl',sample,sample]);
  const rows = stdout.trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(rows.length,2);
  for (const row of rows) {
    assert.equal(row.backend,'CPU');
    assert.equal(row.duration_s,5.4);
    assert.equal(row.segments,1);
    assert.ok(row.compute_s>0 && row.compute_s<=row.elapsed_s);
    assert.equal(row.text,expected);
    assert.deepEqual(row.empty_ranges_s,[]);
  }
  const automatic = await run(binary,['--backend','auto',sample]);
  assert.equal(automatic.stdout.trim(),expected);
  await assert.rejects(run(binary,['--lang','de','--model','.cache/en-ru-uk.tzf',sample]),/SHA-256/);
  await assert.rejects(run(binary,['--lang','unknown',sample]),/Unknown TinyASR language/);
  const shared = await run(binary,['--lang','uk','--fetch']);
  assert.match(shared.stdout,/en-ru-uk\.tzf/);
  assert.equal(shared.stderr,'');
  const model = await readFile('.cache/en-ru-uk.tzf');
  model[model.length-1]^=1;
  const badModel = join(temp,'modified.tzf');
  await writeFile(badModel,model);
  await assert.rejects(run(binary,['--model',badModel,sample]), /SHA-256/);
  const wav = await readFile(sample);
  const truncated = join(temp,'truncated.wav');
  await writeFile(truncated,wav.subarray(0,51000));
  await assert.rejects(run(binary,['--backend','cpu',truncated]), /end of file/i);
  const quiet = join(temp,'silence.wav');
  wav.fill(0,44);
  await writeFile(quiet,wav);
  const silence = await run(binary,['--backend','cpu','--jsonl',quiet]);
  const record = JSON.parse(silence.stdout);
  assert.equal(record.text,'');
  assert.equal(record.segments,1);
  assert.ok(record.compute_s>0 && record.compute_s<=record.elapsed_s);
  assert.deepEqual(record.empty_ranges_s,[[0,5.4]]);
  await assert.rejects(run(binary,['--backend','missing',sample]));
  console.log('Native CPU, auto, model checksum, truncation, silence and batch order passed.');
} finally {
  await rm(temp,{recursive:true,force:true});
}
