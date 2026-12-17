import { source, stream, packets, features, readVoices } from './audio-worker.js';
import { InferenceTime } from './compute.js';
import { gpuWindowLimit, workerCount } from './parallelism.js';
import init, { TinyASR, AudioFile, Features } from './tinyasr.js';

import { locale } from './languages.js';
import { wordTimes } from './timing.js';
import { voiceModel } from './voice-worker.js';

let engine, decoder, segmenter, cpuModel, searchWidth;
const helpers = [];
const options = () => ({ backend: engine.backend, fallback: engine.fallback });

// Translate worker-local clocks to the same monotonic timeline. Capture
// encode completion before waiting for the next window's file read.
const stamp = () => performance.timeOrigin + performance.now();

async function encode(window) {
  const encodeStart = stamp();
  const encoded = await engine.encode(window);
  return { encoded, encodeStart, encodeEnd:stamp() };
}

function decode({ encoded, encodeStart, encodeEnd }) {
  const samples = encoded.samples;
  const levels = encoded.levels;
  const decodeStart = stamp();
  const text = decoder.decode(encoded);
  const decodeEnd = stamp();
  return { samples, levels, text, frames:decoder.take_frames(), encodeStart, encodeEnd, decodeStart, decodeEnd };
}

async function assist({ port, model, language, wasm }) {
  await init({ module_or_path: wasm });
  engine = await TinyASR.load(model, language, 'cpu');
  decoder = engine.take_decoder();
  port.onmessage = async ({data:{ samples, frames, levels }}) => {
    try {
      const input = Features.from_parts(samples, frames, levels);
      const part = decode(await encode(input));
      port.postMessage(part, [part.frames.buffer,part.levels.buffer]);
    } catch (error) { fail(error); }
  };
}

// Only independent, complete ASR windows can run concurrently. One worker
// owns all packet parsing/resampling, so the exact cut points are unchanged.
function assistants(language, count, limit) {
  while (helpers.length < count - 1) {
    const { port1, port2 } = new MessageChannel();
    // Keep the source if a longer file could still need another worker.
    const last = helpers.length === limit - 2;
    const model = last ? cpuModel : cpuModel.slice();
    self.postMessage({ type:'cpu-helper', model, port:port2, language }, [model.buffer, port2]);
    if (last) cpuModel = null;
    const replies = [];
    port1.onmessage = ({data}) => replies.shift()(data);
    port1.onmessageerror = () => fail(new Error('Invalid CPU worker response'));
    helpers.push(block => new Promise(resolve => {
      const samples = block.samples;
      const levels = block.take_levels();
      const frames = block.into_frames();
      replies.push(resolve);
      port1.postMessage({ samples, frames, levels }, [frames.buffer, levels.buffer]);
    }));
  }
  return helpers.slice(0, count - 1);
}

async function parallelCPU(audio, first, workers, emit, time) {
  let block = first, inputError, pending = [];
  const read = () => audio.next_window().catch(error => { inputError = error; });
  while (block) {
    // Queue one independent window ahead per worker. A longer window
    // shouldn't leave the other workers waiting at a barrier.
    const batchStart = stamp();
    const next = [];
    for (const submit of workers) {
      const extra = await read();
      if (!extra) break;
      next.push(submit(extra));
    }
    // The shared decoder and voice model can continue while the primary
    // CPU encoder is synchronous. Hold at most one extra batch.
    if (next.length === workers.length) audio.prefetch?.(workers.length + 1);
    for (const part of pending) emit(await part);
    // Previous replies are in. Only calls in the new batch can overlap now.
    time.retireBefore(batchStart);
    emit(decode(await encode(block)));
    pending = next;
    if (pending.length < workers.length) break;
    block = await read();
  }
  for (const part of pending) emit(await part);
  if (inputError) throw inputError;
}

// Follow the first phrase with a screenful of text. Only this initial
// batch is small. Overlap the remaining full batches with audio preparation.
async function parallelGPU(audio, first, width, emit, time) {
  audio.prefetch?.(width);
  const early = !Number.isFinite(audio.duration) || audio.duration >= 120;
  if (early) emit(decode(await encode(first)));
  let target = early ? Math.min(8, width) : width;
  let batch = early ? [] : [first];
  while (true) {
    let inputError, done = false;
    try {
      while (batch.length < target) {
        const window = await audio.next_window();
        if (!window) { done = true; break; }
        batch.push(window);
      }
    } catch (error) {
      inputError = error;
    }
    target = width;
    if (batch.length && engine.backend !== 'CPU') {
      if (!done && !inputError) audio.prefetch?.(width);
      const start = stamp();
      const results = await engine.recognize(batch, decoder);
      const end = stamp();
      time.add(start, end);
      time.retireBefore(end);
      batch = results ? [] : engine.take_pending();
      const actual = options();
      // The full GPU time applies to all windows just completed. Report
      // their combined duration even on the first event of this batch.
      let remaining = results?.reduce((n, item) => n + item.samples, 0) ?? 0;
      for (const item of results ?? []) {
        const {samples, levels, text, frames} = item;
        item.free();
        remaining -= samples;
        emit({samples, levels, text, frames, remaining}, actual);
      }
    }
    // An automatic device change can happen during the first projection
    // or after several encoder submissions. Nothing partial is published.
    for (const window of batch) {
      const part = decode(await encode(window));
      emit(part);
      time.retireBefore(part.decodeEnd);
    }
    if (inputError) throw inputError;
    if (done) return;
    if (engine.backend === 'CPU') {
      const window = await audio.next_window();
      if (window) await pipelined(audio, window, emit, time);
      return;
    }
  }
}

async function pipelined(audio, first, emit, time) {
  let gpu = engine.backend !== 'CPU';
  let next = encode(first);
  while (next) {
    // At most one GPU command is pending. While it runs, read and
    // featurize one more window. If reading fails, finish the good one.
    let inputError;
    const read = gpu ? audio.next_window().catch(e => { inputError = e; }) : undefined;
    const [encoded, window] = await Promise.all([next, read]);
    // Snapshot before the next encode takes an exclusive borrow of the
    // WASM encoder. Reading its getters while GPU work is pending is invalid.
    const actual = options();
    gpu = actual.backend !== 'CPU';
    next = null;
    if (window && gpu) {
      next = encode(window);
      // Submit before doing the synchronous CPU token search.
      await Promise.resolve();
    }
    emit(decode(encoded), actual);
    // The next encode can overlap this decode, never the previous encode.
    time.retireBefore(encoded.encodeEnd);
    if (inputError) throw inputError;
    if (!gpu) {
      const cpuWindow = read ? window : await audio.next_window();
      if (cpuWindow) next = encode(cpuWindow);
    }
  }
}

async function run({ port, size, backend, language, wasm, cpuWorkers, audioPorts }) {
  if (!engine) await init({ module_or_path: wasm });
  const audio = audioPorts ? await stream(audioPorts) : await AudioFile.open(source(port, size), size);
  try {
    // Decode first, so a rejected file doesn't trigger a model download.
    const first = await audio.next_window();
    const total = audio.duration;
    self.postMessage({type:'opened', total});
    // Avoid preparing a second program for a single window. Once it is
    // resident, the same transcriber can batch shorter recordings too.
    const long = total >= 120 || (searchWidth > 1 && total > 16) ||
      (!Number.isFinite(total) && size >= 262144);
    if (long && backend !== 'cpu') audio.prefetch?.(16);
    else audio.prefetch?.(1);
    if (!engine) {
      const model = await new Promise(resolve => {
        port.onmessage = ({data}) => resolve(new Uint8Array(data));
        port.postMessage({weights: true});
      });
      self.postMessage({ type: 'loading' });
      engine = await TinyASR.load(model, language, backend);
      if (engine.backend === 'CPU' && cpuWorkers > 1) cpuModel = model;
      decoder = engine.take_decoder();
      segmenter = new Intl.Segmenter(locale(language), { granularity: 'word' });
    }
    if (engine.backend !== 'CPU' && long) {
      const limit = gpuWindowLimit(navigator.hardwareConcurrency, navigator.deviceMemory);
      searchWidth ??= await engine.prepare_search(decoder, limit);
    }
    const width = engine.backend !== 'CPU' && long ? searchWidth : 1;
    const active = (helpers.length || cpuModel) ? workerCount(cpuWorkers, total) : 1;
    const count = backend => backend === 'CPU' ? active : 0;
    self.postMessage({ type:'ready', total, ...options(), cpuWorkers:count(engine.backend) });
    let samples = 0;
    const started = performance.now();
    const time = new InferenceTime();
    function emit(part, actual = options()) {
      const { samples:n, levels, text, frames } = part;
      if (part.encodeStart !== undefined) {
        time.add(part.encodeStart, part.encodeEnd);
        time.add(part.decodeStart, part.decodeEnd);
      }
      const start = samples / 16000;
      samples += n;
      const end = samples / 16000;
      const processedSeconds = (samples + (part.remaining ?? 0)) / 16000;
      const words = wordTimes(text, frames, segmenter, start, end);
      self.postMessage({ type:'segment', start, end, total, text, words, levels, processedSeconds, computeMs:time.ms,
        cpuWorkers:count(actual.backend), ...actual },
        [levels.buffer]);
    }
    if (active > 1) {
      const lanes = assistants(language, active, cpuWorkers);
      // Publish the first window while helpers start. Reading enough
      // sound to fill every CPU lane can otherwise delay the first text.
      audio.prefetch?.(active);
      const head = decode(await encode(first));
      emit(head);
      time.retireBefore(head.decodeEnd);
      const next = await audio.next_window();
      if (next) await parallelCPU(audio, next, lanes, emit, time);
    } else if (width > 1) {
      await parallelGPU(audio, first, width, emit, time);
    } else {
      await pipelined(audio, first, emit, time);
    }
    const elapsedMs = performance.now() - started;
    self.postMessage({ type: 'complete', duration: samples / 16000, computeMs: time.ms,
      elapsedMs, ...options(), cpuWorkers:count(engine.backend) });
  } finally {
    audio.free();
  }
}

function fail(error) {
  self.postMessage({ type:'error', message:error.message || String(error) });
}

const tasks = new Map([
  ['cpu-helper', assist], ['packets', packets], ['features', features],
  ['voice-model', voiceModel], ['voice-reader', readVoices]
]);
self.onmessage = ({ data }) => {
  if (typeof globalThis.WebAssembly?.Suspending !== 'function' || typeof WebAssembly.promising !== 'function') {
    return fail(Error('Требуется браузер с поддержкой WebAssembly JSPI. Обновите браузер и повторите попытку.'));
  }
  (tasks.get(data.type) ?? run)(data).catch(fail);
};
