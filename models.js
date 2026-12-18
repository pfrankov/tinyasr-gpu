import catalog from './catalog.js';
import { check, download, selectModel, unpack } from './weights.js';

export const languages = Object.freeze(catalog.models.flatMap(m => m.languages));
export const modelFor = language => selectModel(catalog, language);
export const cacheLimit = 4;
let database;
const sessions = new Map(); // Only when the browser refuses persistent storage.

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

// Keep verified, ready-to-use bytes under the download's immutable digest.
// Only the four speech slots need recency updates. Other groups own one key.
async function update(key, operation, bytes, group) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['weights', 'usage'], 'readwrite');
    const weights = tx.objectStore('weights');
    const usage = tx.objectStore('usage');
    const order = usage.get(group);
    order.onsuccess = () => {
      if (operation === 'touch' && order.result?.[0] === key) return;
      const recent = (order.result ?? []).filter(id => id !== key);
      if (operation === 'remove') weights.delete(key);
      else {
        if (operation === 'save') weights.put(bytes, key);
        else if (!order.result?.includes(key)) return; // deleted in another tab
        recent.unshift(key);
      }
      for (const id of recent.splice(group === 'recent' ? cacheLimit : 1)) weights.delete(id);
      usage.put(recent, group);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

export async function modelState(language) {
  return cacheState(modelFor(language).gzipSha256);
}

export async function cacheState(key) {
  if (sessions.has(key)) return 'session';
  return await read(key, true).catch(() => null) ? 'saved' : 'missing';
}

export async function forgetModel(language) {
  return forgetWeights(modelFor(language).gzipSha256, 'recent');
}

export async function forgetWeights(key, group) {
  if (!sessions.delete(key)) await update(key, 'remove', undefined, group);
}

// Speculative warmup only reads saved weights. A download requires a
// valid audio window or an explicit request to save the language.
export async function loadModel(language, options = {}) {
  return loadWeights(modelFor(language), 'recent', unpack, options);
}

async function verified(spec, bytes) {
  await check(bytes, spec.size, spec.sha256);
  return bytes;
}

// Both speaker analysis and semantic search load a pair of raw files.
// Each file owns a cache slot, regardless of download completion order.
export function loadFiles(files, signal, onProgress, { cachedOnly = false } = {}) {
  const received = files.map(() => 0);
  const total = files.reduce((n, file) => n + file.size, 0);
  return Promise.all(files.map((file, i) => loadWeights(file, file.name, verified, {
    signal, cachedOnly,
    onProgress(data) {
      signal.throwIfAborted();
      if (data.cached) received[i] = file.size;
      if (data.type !== 'download') return;
      received[i] = data.loaded;
      onProgress?.({ type:'download', loaded:received.reduce((n, size) => n + size, 0), total });
    }
  })));
}

async function loadWeights(spec, group, verify, { signal, onProgress, cachedOnly }) {
  const key = spec.gzipSha256 ?? spec.sha256;
  signal?.throwIfAborted();
  const local = sessions.has(key);
  const cached = local ? sessions.get(key) : await read(key, false).catch(() => null);
  signal?.throwIfAborted();
  if (cached) {
    onProgress?.({ type: 'verifying', cached: true });
    try {
      // Upgrade a saved archive in place on its first use, even offline.
      // All subsequent opens check the pinned SHA-256 of the unpacked bytes.
      const archive = spec.gzipSize && cached.byteLength === spec.gzipSize;
      const raw = archive ? await unpack(spec, cached, signal) : await verified(spec, cached);
      signal?.throwIfAborted();
      if (!local && group === 'recent') {
        await update(key, archive ? 'save' : 'touch', raw, group).catch(() => {});
      }
      // A consumer can transfer its buffer into a worker. Keep session
      // storage independent even when the browser denies IndexedDB.
      return local ? raw.slice() : raw;
    } catch (error) {
      signal?.throwIfAborted();
      await forgetWeights(key, group).catch(() => {});
      throw error;
    }
  }
  if (cachedOnly) return null;
  // Report the start of an actual request even if its first byte is slow.
  let percent = 0;
  onProgress?.({ type: 'download', loaded: 0, total: spec.gzipSize ?? spec.size });
  const bytes = await download(spec, signal, (loaded, total) => {
    const now = Math.floor(100 * loaded / total);
    if (now !== percent) onProgress?.({ type: 'download', loaded, total });
    percent = now;
  });
  signal?.throwIfAborted();
  onProgress?.({ type: 'verifying', cached: false });
  const raw = await verify(spec, bytes, signal);
  signal?.throwIfAborted();
  if (group === 'recent') {
    for (const item of catalog.models) sessions.delete(item.gzipSha256);
  }
  try {
    await update(key, 'save', raw, group);
  } catch {
    // IndexedDB may be unavailable e.g. in private or file:// contexts.
    sessions.set(key, raw.slice());
  }
  return raw;
}
