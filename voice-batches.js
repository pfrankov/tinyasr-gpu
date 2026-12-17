import { frameStep, maxStep } from './speaker-groups.js';

const size = 160000;

// A short discussion may provide only one example of a participant. Use
// denser observations when they fit in 32 windows. Long recordings keep
// the 8.1 s stride, independently of the device's inference batch size.
export function voiceGrid(seconds) {
  if (!(seconds > 0 && Number.isFinite(seconds))) return { step: maxStep, windows: undefined };
  const tail = Math.max(0, Math.round(seconds * 16000) - size);
  const step = Math.min(maxStep, Math.max(160, Math.ceil(tail / (31 * frameStep))));
  return { step, windows: 1 + Math.ceil(tail / (step * frameStep)) };
}

// The ASR decoder's silence cuts are independent of speaker boundaries.
// Reframe its PCM stream on an exact grid, keeping just the last overlap.
// EOF at a window boundary must not create an extra all-padding window.
export async function* voiceBatches(audio, first, width, step = maxStep) {
  const overlap = size - step * frameStep;
  let chunk = first,
    offset = 0,
    samples = 0;
  let history;
  while (true) {
    const pcm = new Float32Array(size * width);
    for (let i = 0; i < width; i++) {
      const at = i * size;
      let used = 0;
      if (history) {
        pcm.set(history, at);
        used = overlap;
      }
      while (used < size) {
        if (offset === chunk.length) {
          chunk = await audio.next_pcm();
          offset = 0;
          if (!chunk) {
            if (used > (history ? overlap : 0))
              yield { pcm: pcm.subarray(0, at + size), samples, last: used };
            else if (i) yield { pcm: pcm.subarray(0, at), samples, last: size };
            return;
          }
        }
        const n = Math.min(size - used, chunk.length - offset);
        pcm.set(chunk.subarray(offset, offset + n), at + used);
        offset += n;
        samples += n;
        used += n;
      }
      history = pcm.subarray(at + size - overlap, at + size);
    }
    history = history.slice();
    yield { pcm, samples, last: size };
  }
}
