import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { check, inflateSpeech, readExact, unpack } from '../web/weights.js';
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

test('a streamed speech package must match both digests and both sizes', async () => {
  const bytes = new TextEncoder().encode('approved '.repeat(1024));
  const gz = gzipSync(bytes);
  const digest = data => createHash('sha256').update(data).digest('hex');
  const model = {size:bytes.length,sha256:digest(bytes),gzipSize:gz.length,gzipSha256:digest(gz)};
  const chunks = [], input = stream(gz.subarray(0,3),gz.subarray(3,19),gz.subarray(19));
  assert.deepEqual(await inflateSpeech(model,input,undefined,n=>chunks.push(n)),bytes);
  assert.deepEqual(chunks,[3,19,gz.length]);
  const modified = gz.slice().map((b,i)=>i===4 ? b^1 : b); // mtime differs, payload intact
  await assert.rejects(inflateSpeech(model,stream(modified)),/SHA-256/);
  await assert.rejects(inflateSpeech({...model,sha256:'0'.repeat(64)},stream(gz)),/SHA-256/);
  for (const spec of [{size:1},{size:bytes.length+1},{gzipSize:gz.length-1},{gzipSize:gz.length+1}]) {
    await assert.rejects(inflateSpeech({...model,...spec},stream(gz)),/model response/);
  }
  await assert.rejects(inflateSpeech(model,stream(gz.subarray(0,-1))),/model response/);
  const failure = new TypeError('Network connection closed');
  const interrupted = new ReadableStream({start(c) {c.error(failure);}});
  await assert.rejects(inflateSpeech(model,interrupted),err=>err===failure);
});

test('cancellation releases an inflating stream and a paused background read', async () => {
  for (const speech of [false,true]) {
    const abort = new AbortController(), started = Promise.withResolvers(), closed = Promise.withResolvers();
    const chunk = speech ? gzipSync('model').subarray(0,5) : new Uint8Array(128*1024);
    const body = new ReadableStream({
      start(c) { c.enqueue(chunk); },
      cancel() { closed.resolve(); }
    });
    const task = speech ? inflateSpeech({size:5,gzipSize:25},body,abort.signal,started.resolve) :
      readExact(body,chunk.length+1,abort.signal,started.resolve,new Promise(()=>{}));
    await started.promise;
    abort.abort();
    await assert.rejects(task,{name:'AbortError'});
    await closed.promise;
  }
});
