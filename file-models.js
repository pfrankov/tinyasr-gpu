import { cacheState, modelFor, prepareWeight } from './models.js';
import { speechLead } from './parallelism.js';
import { prepareRuntime } from './resource.js';
import { searchModelFor } from './search-models.js';
import { voiceModels } from './voice-models.js';
import {rankModelFor} from './rank-models.js';

// The language of the recording determines the complete download set.
// Keep the same list for the displayed size, the picker and offline use.
function filesFor(code) {
  return [modelFor(code), ...voiceModels, ...(searchModelFor(code)?.files ?? []), rankModelFor(code)].filter(Boolean);
}

const size = file => file.gzipSize ?? file.size;

export async function fileModelState(code) {
  const files = filesFor(code);
  const states = await Promise.all(files.map(f => cacheState(f.gzipSha256 ?? f.sha256)));
  const missing = files.filter((_,i)=>states[i] === 'missing');
  return {
    speech:states[0],
    session:states.includes('session'),
    bytes:missing.reduce((n,file)=>n+size(file), 0),
    missing:new Set(missing.map(file=>file.url))
  };
}

// Start every file independently. Only an explicit offline download
// waits for the whole set. A selected recording joins just what it needs.
export async function prepareFileModels(code, signal, {missing, onSpeech, onProgress, verifyCache = false, auxiliaryOnly = false} = {}) {
  signal.throwIfAborted();
  const files = filesFor(code);
  if (auxiliaryOnly) {
    // Live inference owns speech and voice weights from the first frame.
    return Promise.allSettled(files.slice(1+voiceModels.length).map(file=>
      prepareWeight(file,{signal,missing:missing?.has(file.url)})));
  }
  const lead = onSpeech && (!missing || missing.has(files[0].url)) ? speechLead(signal) : null;
  const sizes = files.map(file=>!missing || missing.has(file.url) ? size(file) : 0);
  const received = files.map(()=>0);
  const sum = values => values.reduce((n,v)=>n+v,0);
  const loading = files.map((file,i) => prepareWeight(file, {
    signal, verifyCache, missing:missing?.has(file.url),
    headStart:file===rankModelFor(code) ? undefined : i > voiceModels.length ? lead?.search : lead,
    onProgress: onProgress && (data => {
      if (data.cached) sizes[i] = 0;
      else {
        sizes[i] = size(file);
        received[i] = data.loaded ?? sizes[i];
      }
      const total = sum(sizes), loaded = sum(received);
      onProgress(loaded < total ? {type:'download', loaded, total} : {type:'verifying'});
    })
  }));
  if (lead) {
    loading[0] = loading[0].finally(lead.speechSettled);
    Promise.allSettled(loading.slice(0, 1 + voiceModels.length)).then(lead.release);
  }
  if (onSpeech) loading[0] = loading[0].then(onSpeech);
  loading.push(prepareRuntime(signal));
  const results = await Promise.allSettled(loading);
  signal.throwIfAborted();
  const runtime = results.pop();
  if (runtime.status === 'rejected') throw runtime.reason;
  const failed = results.findIndex(result=>result.status==='rejected');
  if (failed < 0) return;
  if (failed === 0) throw results[failed].reason;
  if (files[failed]===rankModelFor(code)) return 'rank';
  return failed <= voiceModels.length ? 'voice' : 'search';
}
