import { prepareRuntime } from './resource.js';
import { workerLimit } from './parallelism.js';
import { cacheState, forgetWeights, loadWeights } from './models.js';
import { check } from './weights.js';
import { voiceModels, speakerModelBytes } from './voice-models.js';
import { regroup, checkCount } from './speaker-groups.js';

export { speakerModelBytes };
export { labelSpeakers } from './speaker-text.js';

export async function speakerModelState() {
  const states = await Promise.all(voiceModels.map(m => cacheState(m.sha256)));
  if (states.includes('missing')) return states.every(s => s === 'missing') ? 'missing' : 'partial';
  return states.includes('session') ? 'session' : 'saved';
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

// Analyze the original recording without loading an ASR model. The reader
// and inference workers only exchange transferable PCM blocks. The public
// result retains enough information to revise a speaker count, no audio.
export async function diarize(file, { backend = 'auto', cpuWorkers, speakers, signal, onProgress } = {}) {
  if (!(file instanceof Blob) || !file.size) throw new TypeError('Expected a nonempty audio file');
  if (!['auto', 'cpu', 'webgpu'].includes(backend)) throw new RangeError('Unknown backend');
  checkCount(speakers);
  const limit = workerLimit(cpuWorkers, navigator.hardwareConcurrency, navigator.deviceMemory);
  signal?.throwIfAborted();
  const start = performance.now();
  const runtime = await prepareRuntime(signal);
  signal?.throwIfAborted();
  const controller = new AbortController();
  const workers = [];
  const { port1, port2 } = new MessageChannel();
  let cancel;
  try {
    const data = await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      const spawn = () => {
        const w = new Worker(runtime.worker);
        workers.push(w);
        w.onerror = w.onmessageerror = e => reject(new Error(e.message || 'Speaker worker failed'));
        return w;
      };
      const reader = spawn();
      port1.onmessage = async ({ data: { start, end } }) => {
        try {
          const block = await file.slice(start, end).arrayBuffer();
          controller.signal.throwIfAborted();
          port1.postMessage(block, [block]);
        } catch (e) {
          reject(e);
        }
      };
      async function prepare(windows) {
        const weights = await loadVoices(controller.signal, onProgress);
        controller.signal.throwIfAborted();
        onProgress?.({ type: 'loading' });
        const ports = [];
        const startLane = requested =>
          new Promise(ready => {
            controller.signal.throwIfAborted();
            const helper = spawn();
            const channel = new MessageChannel();
            ports.push(channel.port1);
            helper.onmessage = ({ data }) => {
              if (data.type === 'error') reject(new Error(data.message));
              else ready(data);
            };
            // Worker copies preserve the cached byte arrays even without IndexedDB.
            helper.postMessage(
              { type: 'voice-model', wasm: runtime.wasm, backend: requested, port: channel.port2, weights },
              [channel.port2]
            );
          });
        const first = await startLane(backend);
        controller.signal.throwIfAborted();
        const count =
          first.backend === 'CPU' && windows ? Math.max(1, Math.min(limit, Math.floor(windows / 3))) : 1;
        await Promise.all(Array.from({ length: count - 1 }, () => startLane('cpu')));
        controller.signal.throwIfAborted();
        const ceiling = navigator.deviceMemory >= 8 ? 32 : navigator.deviceMemory >= 4 ? 12 : 6;
        const width = Math.min(first.capacity, ceiling);
        reader.postMessage(
          { type: 'voice-ready', ports, width, backend: first.backend, fallback: first.fallback },
          ports
        );
      }
      reader.onmessage = ({ data }) => {
        try {
          if (data.type === 'error') reject(new Error(data.message));
          else if (data.type === 'opened') prepare(data.windows).catch(reject);
          else if (data.type === 'diarized') resolve(data);
          else onProgress?.(data);
        } catch (e) {
          reject(e);
        }
      };
      reader.postMessage(
        { type: 'voice-reader', wasm: runtime.wasm, port: port2, size: file.size, speakers },
        [port2]
      );
    });
    return resultFor(data, start);
  } finally {
    controller.abort();
    signal?.removeEventListener('abort', cancel);
    port1.close();
    for (const w of workers) w.terminate();
  }
}
