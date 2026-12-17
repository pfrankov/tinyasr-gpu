// The encoder emits a frame every 40 ms. As in TinyASR's text::spans,
// compensate for the measured ~320 ms delay before the first emission.
// These are estimates. Keep offsets in UTF-16, without rejoining or normalizing
// the transcript, so punctuation and scripts without spaces survive intact.
export function wordTimes(text, frames, segmenter, start, end) {
  const words = [];
  const at = frame => Math.min(end, start + Math.max(0, frame - 8) * .04);
  for (const { index, segment, isWordLike } of segmenter.segment(text)) {
    if (!isWordLike) continue;
    const limit = index + segment.length;
    const prev = words.at(-1);
    const onset = Math.max(prev?.end ?? start, at(frames[index]));
    const tail = Math.min(end, Math.max(onset + .04, at(frames[limit - 1] + 1)));
    if (prev && onset - prev.end <= .32) prev.end = onset;
    words.push({ from: index, to: limit, start: onset, end: tail });
  }
  // A single-token word may span just one frame. Keep it legible across
  // short pauses, while leaving real silence unhighlighted.
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    w.end = Math.min(words[i + 1]?.start ?? end, Math.max(w.end, w.start + .18));
  }
  return words;
}

// Media elements can report a seek a microsecond below its target. Compare
// both clocks at the resolution of the decoded audio, including keyboard seeks.
const sample = t => Math.round(t * 16000);

export function cueIndex(items, seconds) {
  const position = sample(seconds);
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sample(items[mid].start) <= position) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// Ranges are ordered and disjoint. Gaps (silence, unrecognized windows or a
// position not yet reached during inference) have no active item.
export function atTime(items, seconds) {
  const item = items[cueIndex(items, seconds)];
  return item && sample(seconds) < sample(item.end) ? item : null;
}
