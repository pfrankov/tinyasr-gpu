// Shared with the integration tests. No inference
// code or user input determines a URL. Only the pinned catalog can do that.
export function selectModel(catalog, language) {
  const code = language.toLowerCase();
  const spec = catalog.models.find(m => m.languages.some(tag => tag.toLowerCase() === code));
  if (!spec) throw new Error('Unknown TinyASR language');
  const url = `https://raw.githubusercontent.com/dkaraush/tinyasr/${catalog.revision}/models/${spec.name}.gz`;
  return { ...spec, url };
}

export async function check(data, size, sha) {
  if (!globalThis.crypto?.subtle) throw Error('Для проверки модели откройте страницу по HTTPS, на localhost или с диска.');
  if (data.byteLength === size) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    if (hash.every((v, i) => v === parseInt(sha.slice(2 * i, 2 * i + 2), 16))) return;
  }
  throw new Error('TinyASR model size or SHA-256 mismatch');
}

// Never buffer more bytes than the trusted manifest allows, including after
// decompression. Cancel the stream promptly on oversized or aborted reads.
export async function readExact(stream, size, signal, progress) {
  const bytes = new Uint8Array(size);
  const reader = stream.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal?.addEventListener('abort', cancel, { once:true });
  let offset = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      // Abort can race a queued chunk or resolve an outstanding read as done.
      signal?.throwIfAborted();
      if (done) break;
      if (offset + value.byteLength > size) throw Error('Oversized model response');
      bytes.set(value, offset);
      offset += value.byteLength;
      progress?.(offset, size);
    }
    if (offset !== size) throw Error('Truncated model response');
    return bytes;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await cancel();
    reader.releaseLock();
  }
}

export async function download(spec, signal, progress, priority = 'auto') {
  const timeout = AbortSignal.timeout(180000);
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetch(spec.url, {
    signal: active, priority,
    credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    // Pinned Hugging Face files resolve to signed, short-lived CDN URLs.
    redirect: spec.url.startsWith('https://huggingface.co/') ? 'follow' : 'error'
  });
  if (response.status !== 200 || !response.body) throw Error(`Model download failed (HTTP ${response.status})`);
  return readExact(response.body, spec.gzipSize ?? spec.size, active, progress);
}

export async function unpack(spec, compressed, signal) {
  await check(compressed, spec.gzipSize, spec.gzipSha256);
  signal?.throwIfAborted();
  const stream = new Response(compressed).body.pipeThrough(new DecompressionStream('gzip'));
  const raw = await readExact(stream, spec.size, signal);
  await check(raw, spec.size, spec.sha256);
  signal?.throwIfAborted();
  return raw;
}
