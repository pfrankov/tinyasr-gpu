import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { check, readExact, unpack } from '../web/weights.js';
import { catalog, spec } from './pinned.mjs';
import { languageNames, locale } from '../web/languages.js';

const stream = (...chunks) => new ReadableStream({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(Buffer.from(chunk));
    controller.close();
  }
});

test('each language has a unique package, locale and readable label', () => {
  const codes = catalog.models.flatMap(m => m.languages);
  assert.equal(catalog.models.length,37);
  assert.equal(codes.length,94);
  assert.equal(new Set(codes.map(c => c.toLowerCase())).size, codes.length);
  for (const ui of ['en', 'ru']) {
    const label = languageNames(ui);
    assert.equal(new Set(codes.map(label)).size,codes.length);
    assert.equal(label('en'), ui === 'en' ? 'English' : 'Английский');
    assert.equal(label('ru'), ui === 'en' ? 'Russian' : 'Русский');
  }
  for (const code of codes) {
    assert.ok(Intl.getCanonicalLocales(locale(code)).length);
    const m = spec(code);
    assert.match(m.url,/^https:\/\/raw\.githubusercontent\.com\/dkaraush\/tinyasr\/[0-9a-f]{40}\/models\/[a-z-]+\.tzf\.gz$/);
    for (const digest of [m.sha256,m.gzipSha256]) assert.match(digest,/^[0-9a-f]{64}$/);
    assert.ok(m.gzipSize < m.size && m.size < 64*1024*1024);
  }
  assert.equal(spec('UK').url,spec('ru').url);
  assert.equal(spec('bn').name,'bn.tzf');
  assert.notEqual(spec('de').url,spec('ru').url);
  assert.throws(()=>spec('xx'),/Unknown/);
});

test('truncated, modified and oversized data cannot become model files', async () => {
  const bytes = await readExact(stream('ab','c'), 3);
  const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  await check(bytes,3,digest);
  await assert.rejects(check(Buffer.from('abb'),3,digest), /SHA-256/);
  await assert.rejects(readExact(stream(bytes), 4), /Truncated/);
  await assert.rejects(readExact(stream(bytes), 2), /Oversized/);
  const gz = gzipSync(bytes);
  const entry = { size: 3, sha256: digest, gzipSize: gz.length,
    gzipSha256: createHash('sha256').update(gz).digest('hex') };
  assert.deepEqual(await unpack(entry,gz),bytes);
  await assert.rejects(unpack({...entry,size:2},gz),/Oversized/);
  await assert.rejects(unpack({...entry,sha256:'0'.repeat(64)},gz),/SHA-256/);
  await assert.rejects(unpack({...entry,gzipSha256:'0'.repeat(64)},gz),/SHA-256/);
  await assert.rejects(unpack(entry,gz,AbortSignal.abort()),{name:'AbortError'});
});

test('aborting a blocked model read cancels the source and ignores queued progress', async () => {
  const abort = new AbortController();
  const steps = [];
  let cancelled = false, source;
  const input = new ReadableStream({
    start(c) { source = c; },
    cancel() { cancelled = true; }
  });
  const pending = readExact(input, 4, abort.signal, n=>steps.push(n));
  // A chunk can already have resolved the pending read in the same turn.
  source.enqueue(new Uint8Array(2));
  abort.abort();
  await assert.rejects(pending, {name:'AbortError'});
  assert.deepEqual(steps, []);
  assert.ok(cancelled && !input.locked);

  const stalled = new ReadableStream({cancel() { cancelled = true; }});
  cancelled = false;
  const controller = new AbortController();
  const waiting = readExact(stalled, 4, controller.signal);
  controller.abort();
  assert.ok(cancelled);
  await assert.rejects(waiting, {name:'AbortError'});
  assert.ok(!stalled.locked);
});
