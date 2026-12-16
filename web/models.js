import catalog from './catalog.js';
import { download, selectModel, unpack } from './weights.js';

export const languages = Object.freeze(catalog.models.flatMap(m => m.languages));
export const modelFor = language => selectModel(catalog, language);
export const cacheLimit = 4;
let database;
let session; // Only when the browser refuses persistent storage.

function open() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('tinyasr-models', 1);
    const timer = setTimeout(() => reject(Error('Model storage unavailable')), 5000);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('weights');
      request.result.createObjectStore('usage');
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      db.onversionchange = () => { db.close(); database = null; };
      resolve(db);
    };
  });
}

async function read(key, onlyKey) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('weights');
    const store = tx.objectStore('weights');
    const query = onlyKey ? store.getKey(key) : store.get(key);
    tx.oncomplete = () => resolve(query.result);
    tx.onabort = () => reject(tx.error);
  });
}

// Store compressed bytes and update the LRU in one transaction. A cache hit
// updates only the small usage record. Reads and writes are keyed by digest,
// so a change of language or model revision cannot return another checkpoint.
async function update(key, operation, bytes) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['weights', 'usage'], 'readwrite');
    const weights = tx.objectStore('weights');
    const usage = tx.objectStore('usage');
    const order = usage.get('recent');
    order.onsuccess = () => {
      const recent = (order.result ?? []).filter(id => id !== key);
      if (operation === 'remove') weights.delete(key);
      else {
        if (operation === 'save') weights.put(bytes, key);
        else if (!order.result?.includes(key)) return; // deleted in another tab
        recent.unshift(key);
      }
      for (const id of recent.splice(cacheLimit)) weights.delete(id);
      usage.put(recent, 'recent');
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

export async function modelState(language) {
  const key = modelFor(language).gzipSha256;
  if (session?.key === key) return 'session';
  return await read(key, true).catch(() => null) ? 'saved' : 'missing';
}

export async function forgetModel(language) {
  const key = modelFor(language).gzipSha256;
  if (session?.key === key) session = null;
  else await update(key, 'remove');
}

// Called only after the first valid audio window, or by explicit prefetch.
// No audio, path, or file name participates in the request.
export async function loadModel(language, { signal, onProgress } = {}) {
  const spec = modelFor(language);
  const key = spec.gzipSha256;
  signal?.throwIfAborted();
  const local = session?.key === key;
  const cached = local ? session.bytes : await read(key, false).catch(() => null);
  signal?.throwIfAborted();
  if (cached) {
    onProgress?.({ type: 'verifying', cached: true });
    try {
      const raw = await unpack(spec, cached, signal);
      if (!local) await update(key, 'touch').catch(() => {});
      return raw;
    } catch (error) {
      signal?.throwIfAborted();
      await forgetModel(language).catch(() => {});
      throw error;
    }
  }
  let percent = -1;
  const compressed = await download(spec, signal, (loaded, total) => {
    const now = Math.floor(100 * loaded / total);
    if (now !== percent) onProgress?.({ type: 'download', loaded, total });
    percent = now;
  });
  onProgress?.({ type: 'verifying', cached: false });
  const raw = await unpack(spec, compressed, signal);
  try {
    await update(key, 'save', compressed);
    session = null;
  } catch {
    // IndexedDB may be unavailable e.g. in private or file:// contexts.
    session = { key, bytes: compressed };
  }
  return raw;
}
