// Each CPU worker has a separate WASM memory and a copy of the model.
// Use at most half the advertised logical cores. Only increase the default
// beyond two workers on browsers that report sufficient device memory.
export function workerLimit(requested, cores, memory) {
  if (requested !== undefined) {
    if (!Number.isInteger(requested) || requested < 1 || requested > 6) {
      throw new RangeError('cpuWorkers must be an integer from 1 to 6');
    }
    return requested;
  }
  const capacity = memory >= 16 ? 6 : memory >= 8 ? 4 : memory < 4 ? 1 : 2;
  return Math.max(1, Math.min(capacity, Math.floor((cores || 1) / 2)));
}

// Keep small files on one worker. No point allocating workers for windows
// that cannot exist. The maximum encoder window has a duration of 16 s.
export function workerCount(limit, seconds) {
  return Number.isFinite(seconds) && seconds >= 60 ? Math.min(limit, Math.floor(seconds / 16)) : 1;
}

// A GPU storage binding limit says nothing about free RAM. Keep the
// encoder width and decoder queue small on constrained or unknown devices.
export function gpuWindowLimit(cores, memory) {
  if (!(cores > 4) || memory <= 4) return 16;
  if (!(cores >= 8 && memory >= 8)) return 48;
  return 96;
}
