// The codec reads small packets and sometimes seeks. Ordinary files use
// one block. For interleaved movies overlap one more scatter/gather read
// with decoding, without increasing the four physical reads in flight.
export function readAhead(size, pull, pipeline = false, block = 512 * 1024) {
  let base = 0, buffer = new Uint8Array(), pending;
  const load = async (start, end = start) =>
    new Uint8Array(await pull(start, Math.min(size, Math.max(start + block, end))));
  return {
    async read(start, end) {
      const limit = base + buffer.length;
      if (start < base || end > limit) {
        // Let a pending read settle even on a seek. Codec requests are
        // bounded to one block and may straddle the read-ahead boundary.
        const next = await pending;
        pending = undefined;
        if (next && start >= base && start <= limit) {
          const tail = buffer.subarray(start - base);
          base = limit;
          buffer = next;
          if (tail.length) {
            const result = new Uint8Array(tail.length + Math.min(end - base, buffer.length));
            result.set(tail);
            result.set(buffer.subarray(0, end - base), tail.length);
            return result;
          }
        } else {
          base = start;
          buffer = await load(start, end);
        }
      }
      if (pipeline && !pending && end - base > block / 4 && base + buffer.length < size) {
        pending = load(base + buffer.length);
        // The next read observes failures. The consumer may also stop here.
        pending.catch(() => {});
      }
      return buffer.subarray(start - base, end - base);
    }
  };
}
