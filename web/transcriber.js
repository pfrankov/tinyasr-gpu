import { workerLimit } from './parallelism.js';
import { prepareRuntime } from './resource.js';
import { isMovie, playbackWave } from './soundtrack.js';
import { analyzeVoices } from './diarization.js';
import { loadModel, modelFor } from './models.js';
export { languages, modelFor, modelState, forgetModel } from './models.js';
export { diarize, labelSpeakers, speakerModelState, speakerModelBytes, prepareSpeakerModels, forgetSpeakerModels } from './diarization.js';

export async function prepareModel(language, options = {}) {
  modelFor(language);
  await prepareRuntime(options.signal);
  await loadModel(language, options);
  return modelFor(language);
}

// Keep one loaded model in a dedicated worker. Each request is a local Blob.
// Cancellation tears down the worker, including in the middle of a CPU pass.
export class Transcriber {
  #worker;
  #helpers = [];
  #voiceWorkers = [];
  #cpuWorkers;
  #backend;
  #language;
  #active;

  constructor({ backend = 'auto', language = 'ru', cpuWorkers } = {}) {
    const { hardwareConcurrency: cores, deviceMemory: memory } = navigator;
    this.#cpuWorkers = workerLimit(cpuWorkers, cores, memory);
    if (!['auto', 'cpu', 'webgpu'].includes(backend)) throw new Error('Unknown backend');
    modelFor(language); // reject unknown codes before any I/O
    this.#language = language;
    this.#backend = backend;
  }

  async transcribe(file, { onProgress, signal, diarization = false, onSpeakerProgress, onAudio, onWaveform } = {}) {
    if (!(file instanceof Blob) || !file.size) throw new TypeError('Expected a nonempty audio or video file');
    if (typeof diarization !== 'boolean') throw new TypeError('Expected a boolean for diarization');
    if (this.#active) throw new Error('Дождитесь окончания текущего распознавания.');
    signal?.throwIfAborted();
    const start = performance.now();
    const segments = [];
    const parts = [];
    const fresh = !this.#worker;
    const controller = new AbortController();
    this.#active = { controller };
    let worker, voices, textReady = false;
    const preparation = [];
    // After the final ASR window only the voice branch can still be busy.
    // Tear it down on abort and keep the idle recognizer for the next file.
    const cancel = () => textReady ? controller.abort() : this.close();
    const { port1, port2 } = new MessageChannel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      // Blob.arrayBuffer() cannot be interrupted. A slow four-byte format
      // probe must not hold up cancellation or launch a worker after it.
      const cancelled = new Promise((_, reject) => { this.#active.reject = reject; });
      const [runtime, movie] = await Promise.race([
        Promise.all([prepareRuntime(controller.signal), isMovie(file)]),
        cancelled
      ]);
      controller.signal.throwIfAborted();
      worker = this.#worker ??= new Worker(runtime.worker);
      return await new Promise((resolve, reject) => {
        this.#active.reject = reject;
        worker.onerror = error => reject(new Error(error.message || 'Не удалось запустить Web Worker.'));
        worker.onmessageerror = () => reject(new Error('Не удалось прочитать ответ Web Worker.'));
        worker.onmessage = ({ data }) => {
          try {
            if (data.type === 'error') throw new Error(data.message);
            if (data.type === 'waveform') {
              onWaveform(data);
              return;
            }
            if (data.type === 'opened') {
              if (!movie) onAudio?.(file);
              else onProgress?.({ type: 'extracting', total: data.total });
              return;
            }
            if (data.type === 'audio') {
              if (data.part) parts.push(data.part);
              else onAudio?.(playbackWave(parts.splice(0)));
              return;
            }
            if (data.type === 'cpu-helper') {
              // Helpers receive verified model bytes from the primary
              // worker. They never request the model or read the audio file.
              const helper = new Worker(runtime.worker);
              this.#helpers.push(helper);
              const fail = e => this.#active?.reject?.(new Error(e.message || 'CPU worker failed'));
              helper.onerror = helper.onmessageerror = fail;
              helper.onmessage = e => fail(e.data);
              helper.postMessage({ ...data, wasm:runtime.wasm }, [data.port, data.model.buffer]);
              return;
            }
            if (data.type === 'segment') {
              const { start, end, text, words, backend } = data;
              segments.push({ start, end, text, words, backend });
            }
            if (data.type === 'complete') {
              const { duration, computeMs, elapsedMs, backend, fallback, cpuWorkers } = data;
              const metrics = {duration, computeMs, elapsedMs, backend, fallback, cpuWorkers};
              const finish = extra => resolve({ text: segments.map(s => s.text).filter(Boolean).join(' '),
                segments, ...metrics, ...extra, totalMs: performance.now() - start });
              if (voices) {
                textReady = true;
                onProgress?.({type:'transcribed', ...metrics});
                voices.then(extra => controller.signal.aborted ? reject(controller.signal.reason) : finish(extra));
              } else finish();
            } else {
              onProgress?.(data);
            }
          } catch (error) {
            reject(error);
          }
        };
        // File access stays with the page that owns the Blob. One request at
        // a time, no base64, with ownership of every block moved to the worker.
        const serve = port => async ({data: {start, end, weights}}) => {
          try {
            const block = weights
              ? (await loadModel(this.#language, { signal: controller.signal, onProgress })).buffer
              : await file.slice(start, end).arrayBuffer();
            controller.signal.throwIfAborted();
            port.postMessage(block, [block]);
          } catch (error) { reject(error); }
        };
        port1.onmessage = serve(port1);
        let audioPorts;
        const transfers = [port2];
        if (movie || diarization || onWaveform ||
            (this.#backend !== 'cpu' && navigator.gpu && this.#cpuWorkers > 1 && file.size >= 1024 * 1024)) {
          const filePort = new MessageChannel();
          const control = new MessageChannel();
          const pcm = new MessageChannel();
          const input = new MessageChannel();
          filePort.port1.onmessage = serve(filePort.port1);
          preparation.push(() => filePort.port1.close());
          const helper = (type, ports, options) => {
            const thread = new Worker(runtime.worker);
            preparation.push(() => thread.terminate());
            thread.onerror = thread.onmessageerror = e => reject(new Error(e.message || 'Audio worker failed'));
            thread.onmessage = ({data}) => { if (data.type === 'error') reject(new Error(data.message)); };
            thread.postMessage({type, wasm:runtime.wasm, size:file.size, ...ports, ...options}, Object.values(ports));
            return thread;
          };
          const reader = helper('packets', {file:filePort.port2,control:control.port2,output:pcm.port1},
            {movie:movie ? file : undefined, playback:movie && Boolean(onAudio), diarization});
          if (diarization) {
            // Keep the speaker branch independent. Failure to get its weights
            // or run its model must not discard recognized words.
            voices = analyzeVoices(runtime, reader, {
              backend:this.#backend, limit:Math.max(1, Math.floor(this.#cpuWorkers / 3)),
              signal:controller.signal, onProgress:onSpeakerProgress, pool:this.#voiceWorkers
            }, start).then(diarization => ({diarization}), speakerError => ({speakerError}));
          }
          helper('features',{input:pcm.port2,output:input.port1});
          audioPorts = {control:control.port1, input:input.port2, waveform:Boolean(onWaveform)};
          transfers.push(control.port1, input.port2);
        }
        worker.postMessage({
          audioPorts, port: port2, size: file.size, backend: this.#backend, cpuWorkers:this.#cpuWorkers,
          language: this.#language, ...(fresh ? { wasm: runtime.wasm } : {})
        }, transfers);
      });
    } catch (error) {
      if (textReady && controller.signal.aborted) throw error;
      this.close();
      if (segments.length && parts.length) {
        const end = segments.at(-1).end;
        onAudio?.(playbackWave(parts, end), end);
      }
      throw error;
    } finally {
      for (const release of preparation) release();
      port1.close();
      signal?.removeEventListener('abort', cancel);
      this.#active = null;
      if (worker) worker.onmessage = worker.onmessageerror = worker.onerror = null;
    }
  }

  close() {
    for (const worker of this.#voiceWorkers) worker.terminate();
    this.#voiceWorkers.length = 0;
    for (const helper of this.#helpers) helper.terminate();
    this.#helpers.length = 0;
    this.#worker?.terminate();
    this.#worker = null;
    this.#active?.controller.abort();
    this.#active?.reject?.(new DOMException('Распознавание остановлено.', 'AbortError'));
  }
}
