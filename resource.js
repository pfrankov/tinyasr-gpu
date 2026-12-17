import { asset } from './assets.js';

export async function bytes(name, signal) {
  const source = await asset(name);
  if (source instanceof ArrayBuffer) return source;
  try {
    const timeout = AbortSignal.timeout(120000);
    const response = await fetch(source, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    return await response.arrayBuffer();
  } catch (error) {
    signal?.throwIfAborted();
    throw Error(`Не удалось загрузить файл приложения ${name}. Проверьте доступ к сайту.`, {cause:error});
  }
}

// Compile once and share the WebAssembly.Module with all workers. With prefetch, even a
// newly-created worker after an offline backend switch needs no network.
let runtime;
export async function prepareRuntime(signal) {
  if (runtime) return runtime;
  const [code, wasm] = await Promise.all([
    bytes('worker.js', signal), bytes('tinyasr_bg.wasm', signal).then(bytes => WebAssembly.compile(bytes))
  ]);
  signal?.throwIfAborted();
  return runtime ??= {
    worker: URL.createObjectURL(new Blob([code], {type:'text/javascript'})),
    wasm
  };
}
