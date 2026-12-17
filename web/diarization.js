import { prepareRuntime } from './resource.js';
import { isMovie } from './soundtrack.js';
import { workerLimit } from './parallelism.js';
import { cacheState, forgetWeights, loadWeights } from './models.js';
import { check } from './weights.js';
import { voiceModels, speakerModelBytes } from './voice-models.js';
import { regroup, checkCount } from './speaker-groups.js';

export { speakerModelBytes };
export { labelSpeakers } from './speaker-text.js';

export async function speakerCache() {
  const states = await Promise.all(voiceModels.map(m => cacheState(m.sha256)));
  const missing = voiceModels.reduce((sum, m, i) => sum + (states[i] === 'missing' ? m.size : 0), 0);
  const state = missing
    ? missing === speakerModelBytes
      ? 'missing'
      : 'partial'
    : states.includes('session')
      ? 'session'
      : 'saved';
  return { state, missing };
}

export async function speakerModelState() {
  return (await speakerCache()).state;
}

export async function forgetSpeakerModels() {
  await Promise.all(
    voiceModels.map(async m => {
      if ((await cacheState(m.sha256)) !== 'missing') await forgetWeights(m.sha256, m.name);
    })
  );
}

async function verified(model, bytes) {
  await check(bytes, model.size, model.sha256);
  return bytes;
}

// Keep the regroup closure independent of the reader, its file and its workers.
function resultFor({ grouping, type, ...result }, start) {
  return {
    ...result,
    totalMs: performance.now() - start,
    maxSpeakers: grouping.limit,
    regroup: count => regroup(grouping, count)
  };
}

async function loadVoices(signal, onProgress) {
  const received = [0, 0];
  return Promise.all(
    voiceModels.map((model, i) =>
      loadWeights(model, model.name, verified, {
        signal,
        onProgress(data) {
          signal.throwIfAborted();
          if (data.type === 'download' || data.cached) {
            received[i] = data.loaded ?? model.size;
            if (data.type === 'download')
              onProgress?.({ type: 'download', loaded: received[0] + received[1], total: speakerModelBytes });
          }
        }
      })
    )
  );
}

export async function prepareSpeakerModels({ signal, onProgress } = {}) {
  const controller = new AbortController();
  try {
    await loadVoices(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal, onProgress);
  } finally {
    controller.abort();
  }
}

// The joint pipeline uses the packet worker as coordinator. A standalone
// diarize call owns a reader but uses exactly the same model and grid code.
export async function analyzeVoices(runtime, reader, { backend, limit, signal, onProgress, pool }, start) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const workers = pool ?? [];
  let cancel,
    message,
    complete = false;
  try {
    const data = await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      async function prepare(windows) {
        const ports = [];
        let loading;
        async function startLane(index, requested) {
          const fresh = !workers[index];
          const weights = fresh ? await (loading ??= loadVoices(controller.signal, onProgress)) : undefined;
          controller.signal.throwIfAborted();
          if (fresh && !index) onProgress?.({ type: 'loading' });
          return new Promise(ready => {
            controller.signal.throwIfAborted();
            const helper = (workers[index] ??= new Worker(runtime.worker));
            helper.onerror = helper.onmessageerror = e =>
              reject(new Error(e.message || 'Speaker worker failed'));
            const channel = new MessageChannel();
            ports[index] = channel.port1;
            helper.onmessage = ({ data }) => {
              if (data.type === 'error') reject(new Error(data.message));
              else ready(data);
            };
            // Worker copies preserve the cached byte arrays even without IndexedDB.
            helper.postMessage(
              {
                type: 'voice-model',
                port: channel.port2,
                ...(fresh ? { wasm: runtime.wasm, backend: requested, weights } : {})
              },
              [channel.port2]
            );
          });
        }
        const first = await startLane(0, backend);
        controller.signal.throwIfAborted();
        const count =
          first.backend === 'CPU' && windows ? Math.max(1, Math.min(limit, Math.floor(windows / 3))) : 1;
        await Promise.all(Array.from({ length: count - 1 }, (_, i) => startLane(i + 1, 'cpu')));
        controller.signal.throwIfAborted();
        const ceiling = navigator.deviceMemory >= 8 ? 32 : navigator.deviceMemory >= 4 ? 12 : 6;
        const width = Math.min(first.capacity, ceiling);
        reader.postMessage(
          { type: 'voice-ready', ports, width, backend: first.backend, fallback: first.fallback },
          ports
        );
      }
      message = ({ data }) => {
        try {
          if (data.type === 'error' || data.type === 'voice-error') reject(new Error(data.message));
          else if (data.type === 'opened') prepare(data.windows).catch(reject);
          else if (data.type === 'diarized') resolve(data);
          else onProgress?.(data);
        } catch (e) {
          reject(e);
        }
      };
      reader.addEventListener('message', message);
    });
    const result = resultFor(data, start);
    complete = true;
    return result;
  } catch (error) {
    reader.postMessage({ type: 'voice-cancel' });
    throw error;
  } finally {
    controller.abort();
    reader.removeEventListener('message', message);
    signal?.removeEventListener('abort', cancel);
    for (const w of workers) {
      w.onerror = w.onmessageerror = w.onmessage = null;
      if (!pool || !complete) w.terminate();
    }
    if (!complete) workers.length = 0;
  }
}

export async function diarize(file, { backend = 'auto', cpuWorkers, speakers, signal, onProgress } = {}) {
  if (!(file instanceof Blob) || !file.size) throw new TypeError('Expected a nonempty audio or video file');
  if (!['auto', 'cpu', 'webgpu'].includes(backend)) throw new RangeError('Unknown backend');
  checkCount(speakers);
  const limit = workerLimit(cpuWorkers, navigator.hardwareConcurrency, navigator.deviceMemory);
  signal?.throwIfAborted();
  const start = performance.now();
  const [runtime, movie] = await Promise.all([prepareRuntime(signal), isMovie(file)]);
  signal?.throwIfAborted();
  const reader = new Worker(runtime.worker);
  const controller = new AbortController();
  const { port1, port2 } = new MessageChannel();
  try {
    reader.onerror = reader.onmessageerror = e =>
      controller.abort(Error(e.message || 'Speaker reader failed'));
    port1.onmessage = async ({ data: { start, end } }) => {
      try {
        const block = await file.slice(start, end).arrayBuffer();
        port1.postMessage(block, [block]);
      } catch (error) {
        controller.abort(error);
      }
    };
    reader.postMessage(
      {
        type: 'voice-reader',
        wasm: runtime.wasm,
        file: port2,
        movie: movie ? file : undefined,
        size: file.size,
        speakers
      },
      [port2]
    );
    const stop = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    return await analyzeVoices(runtime, reader, { backend, limit, signal: stop, onProgress }, start);
  } finally {
    port1.close();
    reader.terminate();
  }
}
