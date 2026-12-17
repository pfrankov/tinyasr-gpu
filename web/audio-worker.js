import init, { AudioFile, FeatureExtractor, Features } from './tinyasr.js';
import { movieAudio } from './movie.js';
import { movieTimeline, playbackPart } from './soundtrack.js';
import { speakerFeed, voiceReader } from './voice-worker.js';

// The codec reads small packets and may seek. Amortize page/worker round
// trips with a single read-ahead window bounded to 512 KiB.
export function readAhead(size, pull) {
  let base = 0;
  let cache = new Uint8Array();
  return {
    async read(start, end) {
      if (start < base || end > base + cache.length) {
        base = start;
        cache = new Uint8Array(await pull(start, Math.min(size, start + 524288)));
      }
      return cache.subarray(start - base, end - base);
    }
  };
}

export function source(port, size) {
  return readAhead(
    size,
    (start, end) =>
      new Promise(resolve => {
        port.onmessage = ({ data }) => resolve(data);
        port.postMessage({ start, end });
      })
  );
}

async function openAudio({ wasm, file, size, movie }) {
  await init({ module_or_path: wasm });
  if (!movie) return AudioFile.open(source(file, size), size);
  const metadata = await movieAudio(movie);
  const { stream } = metadata;
  const edits = movieTimeline(metadata);
  const audio = await AudioFile.open(readAhead(stream.size, stream.read), stream.size);
  if (edits) audio.set_timeline(edits);
  return audio;
}

export async function readVoices(data) {
  const audio = await openAudio(data);
  try {
    await voiceReader(audio, data.speakers);
  } finally {
    audio.free();
    data.file?.close();
  }
}

// Keep packet decoding and feature extraction off the WebGPU worker. Neither
// helper holds the checkpoint. Buffers change owners at each handoff.
export async function packets(data) {
  const { control, output, diarization, playback } = data;
  const audio = await openAudio(data);
  output.postMessage({ type: 'open', duration: audio.duration });
  const voices = diarization && speakerFeed(audio.duration);
  let demand = 0,
    busy = false;
  control.onmessage = async ({ data: n }) => {
    demand += n;
    if (busy) return;
    busy = true;
    try {
      while (demand > 0) {
        const pcm = await audio.next_pcm();
        const sent = voices && voices(pcm);
        if (!pcm) {
          output.postMessage({ type: 'end', playback });
          audio.free();
          control.close();
          await sent;
          return;
        }
        const part = playback ? playbackPart(pcm) : undefined;
        output.postMessage({ type: 'pcm', pcm, part }, [pcm.buffer]);
        demand--;
        if (sent) await sent;
      }
      busy = false;
    } catch (e) {
      output.postMessage({ type: 'error', message: e.message || String(e) });
      control.close();
    }
  };
}

export async function features({ wasm, input, output }) {
  await init({ module_or_path: wasm });
  const fbank = FeatureExtractor.create();
  input.onmessage = ({ data }) => {
    if (data.type !== 'pcm') return output.postMessage(data);
    const w = fbank.extract(data.pcm);
    const samples = w.samples,
      levels = w.take_levels(),
      frames = w.into_frames();
    output.postMessage({ type: 'window', samples, levels, frames, part: data.part }, [
      levels.buffer,
      frames.buffer
    ]);
  };
}

// Up to four PCM windows can be in flight. Keep at most one more batch
// of features ready, independent of file length. Deliver errors in order.
export function stream({ control, input, waveform }) {
  return new Promise((opened, reject) => {
    const queue = [];
    let samples = 0, total;
    let target = 0,
      sent = 0,
      wake,
      done = false;
    function prefetch(count) {
      target = Math.max(target, count);
      const n = Math.min(4 - sent, target - queue.length - sent);
      if (!done && n > 0) {
        sent += n;
        control.postMessage(n);
      }
    }
    async function next_window() {
      if (done && !queue.length) return;
      prefetch(1);
      if (!queue.length)
        await new Promise(resolve => {
          wake = resolve;
        });
      target--;
      const data = queue.shift();
      if (data.type === 'error') throw Error(data.message);
      if (data.type === 'window') return Features.from_parts(data.samples, data.frames, data.levels);
    }
    function free() {
      control.close();
      input.close();
    }
    input.onmessageerror = () => {
      const error = Error('Invalid audio worker response');
      reject(error);
      queue.push({ type: 'error', message: error.message });
      done = true;
      wake?.();
    };
    input.onmessage = ({ data }) => {
      if (data.type === 'open') {
        total = data.duration;
        opened({ duration: data.duration, prefetch, next_window, free });
        return;
      }
      if (waveform && data.type === 'window') {
        // One byte per 100 ms. Keep the original buffer for the segment
        // and send the overview as soon as the decoder has the samples.
        const start = samples / 16000;
        samples += data.samples;
        self.postMessage({type:'waveform', start, end:samples / 16000, total, levels:data.levels});
      }
      if (data.part || data.playback) self.postMessage({ type: 'audio', part: data.part });
      queue.push(data);
      sent--;
      if (data.type !== 'window') done = true;
      else prefetch(0);
      wake?.();
      wake = undefined;
    };
  });
}
