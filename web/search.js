import { bytes } from './resource.js';
import { cacheState, forgetWeights, loadFiles } from './models.js';

let workerSource;

export async function cachedSearchFiles(model) {
  const states = await Promise.all(model.files.map(f => cacheState(f.sha256)));
  return states.filter(state => state !== 'missing').length;
}

export function forgetSearchFiles(model) {
  return Promise.all(model.files.map(f => forgetWeights(f.sha256, f.name)));
}

// Own one index per open recording. Only the fixed model files and the
// worker script are fetched. Paragraphs and queries stay in this tab.
export function createSearch(update) {
  let job, latest, timer, idle, failed = false;

  function close() {
    clearTimeout(timer);
    clearTimeout(idle);
    timer = latest = null;
    failed = false;
    if (!job) return;
    job.controller.abort();
    job.worker?.terminate();
    if (job.url) URL.revokeObjectURL(job.url);
    job = null;
  }

  function fail(state) {
    if (job !== state) return;
    close();
    failed = true;
    update({type:'error'});
  }

  function send() {
    timer = null;
    if (!job?.worker || job.busy || !latest) return;
    const { rows, term } = latest;
    const from = job.rows === rows ? job.count : 0;
    const paragraphs = rows.slice(from).map(row => row.text);
    const excluded = [];
    for (let i = 0; i < rows.length; i++) if (rows[i].matched) excluded.push(i);
    job.rows = rows;
    job.term = term;
    job.count = rows.length;
    job.busy = true;
    job.worker.postMessage({ term, from, paragraphs, excluded });
  }

  async function open(model) {
    timer = null;
    const state = job = { controller:new AbortController() };
    const {signal} = state.controller;
    try {
      const [source, [weights, tokenizer]] = await Promise.all([
        workerSource ?? bytes('search-worker.js', signal),
        loadFiles(model.files, signal, data => update(data))
      ]);
      if (signal.aborted) return;
      workerSource = source;
      state.url = URL.createObjectURL(new Blob([source], {type:'text/javascript'}));
      const worker = state.worker = new Worker(state.url);
      worker.onerror = worker.onmessageerror = () => fail(state);
      worker.onmessage = ({data}) => {
        if (state !== job) return;
        state.busy = false;
        // Edits or regrouping invalidate an answer. Appends do not: publish
        // the searched prefix even if ASR produces text faster than we index.
        if (latest.rows !== state.rows || latest.term !== state.term) return send();
        if (state.count < latest.rows.length) timer = setTimeout(send, 160);
        else idle = setTimeout(close, 60000);
        update({type:'ready', rows:data.rows});
      };
      // The verified arrays may double as the session cache when persistent
      // storage is unavailable. Leave those buffers intact.
      worker.postMessage({weights, tokenizer});
      update({type:'indexing'});
      send();
    } catch {
      fail(state);
    }
  }

  function request(model, term, rows, append = false) {
    clearTimeout(idle);
    if (failed) return update({type:'error'});
    latest = { term, rows };
    if (!job) {
      if (append && timer) return;
      clearTimeout(timer);
      // Debounce network access only. Key lookups are cheap and let a
      // verified cache rebuild the index immediately after Clear or idle.
      const delay = timer = setTimeout(() => open(model), 200);
      update({type:'waiting'});
      cachedSearchFiles(model).then(count => {
        if (timer !== delay || count !== model.files.length) return;
        clearTimeout(timer);
        open(model);
      });
    } else if (job.worker && !job.busy) {
      // Batch newly arriving ASR windows. A user edit never waits for them.
      if (append) timer ??= setTimeout(send, 160);
      else {
        clearTimeout(timer);
        send();
      }
    }
  }

  return { request, close };
}
