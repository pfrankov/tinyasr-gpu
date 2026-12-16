import init, { AudioFile, FeatureExtractor, Features } from './tinyasr.js';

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
  return readAhead(size, (start, end) => new Promise(resolve => {
    port.onmessage = ({data}) => resolve(data);
    port.postMessage({start, end});
  }));
}

// Keep packet decoding and feature extraction off the WebGPU worker. Neither
// helper holds the checkpoint. Buffers change owners at each handoff.
export async function packets({ wasm, file, size, control, output }) {
  await init({module_or_path:wasm});
  const audio = await AudioFile.open(source(file, size), size);
  output.postMessage({type:'open', duration:audio.duration});
  let demand = 0, busy = false;
  control.onmessage = async ({data:n}) => {
    demand += n;
    if (busy) return;
    busy = true;
    try {
      while (demand > 0) {
        const pcm = await audio.next_pcm();
        if (!pcm) {
          output.postMessage({type:'end'});
          audio.free();
          control.close();
          return;
        }
        output.postMessage({type:'pcm', pcm}, [pcm.buffer]);
        demand--;
      }
      busy = false;
    } catch (e) {
      output.postMessage({type:'error', message:e.message || String(e)});
      control.close();
    }
  };
}

export async function features({ wasm, input, output }) {
  await init({module_or_path:wasm});
  const fbank = FeatureExtractor.create();
  input.onmessage = ({data}) => {
    if (data.type !== 'pcm') return output.postMessage(data);
    const w = fbank.extract(data.pcm);
    const samples = w.samples, levels = w.take_levels(), frames = w.into_frames();
    output.postMessage({type:'window', samples, levels, frames}, [levels.buffer, frames.buffer]);
  };
}

// Up to four PCM windows can be in flight. Keep at most one more batch
// of features ready, independent of file length. Deliver errors in order.
export function stream({control, input}) {
  return new Promise((opened, reject) => {
    const queue = [];
    let target = 0, sent = 0, wake, done = false;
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
      if (!queue.length) await new Promise(resolve => { wake = resolve; });
      target--;
      const data = queue.shift();
      if (data.type === 'error') throw Error(data.message);
      if (data.type === 'window') return Features.from_parts(data.samples, data.frames, data.levels);
    }
    function free() { control.close(); input.close(); }
    input.onmessageerror = () => {
      const error = Error('Invalid audio worker response');
      reject(error);
      queue.push({type:'error',message:error.message});
      done = true;
      wake?.();
    };
    input.onmessage = ({data}) => {
      if (data.type === 'open') {
        opened({duration:data.duration, prefetch, next_window, free});
        return;
      }
      queue.push(data);
      sent--;
      if (data.type !== 'window') done = true;
      else prefetch(0);
      wake?.();
      wake = undefined;
    };
  });
}
