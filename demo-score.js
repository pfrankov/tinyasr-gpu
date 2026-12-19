import {bytes} from './resource.js';
import {check} from './weights.js';
import {strings,ui} from './i18n.js';

const $=id=>document.getElementById(id);
const percent=new Intl.NumberFormat(ui,{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2}).format;
const transcript=parts=>parts?.map(p=>p.text).join(' ');

async function load(example,source,signal) {
  const [data,code]=await Promise.all([bytes(example.reference,signal),bytes('wer-worker.js',signal)]);
  await check(data,example.referenceBytes,example.referenceHash);
  const reference=JSON.parse(new TextDecoder().decode(data));
  await check(source,example.bytes,reference.audio);
  return {reference,code};
}

export function demoScore() {
  const button=$('wer'),dialog=$('werDialog');
  let controller,assets,job;
  button.onclick=()=>dialog.showModal();
  function cancel() {
    job?.worker?.terminate();
    job=undefined;
  }
  function reset() {
    cancel();
    controller?.abort();
    controller=assets=undefined;
    dialog.close();
    button.hidden=true;
    button.removeAttribute('aria-busy');
  }
  function prepare(example,source) {
    controller=new AbortController();
    // A missing or mismatched reference must never block transcription.
    assets=load(example,source,controller.signal).catch(()=>null);
  }
  function display(result) {
    const prior=result?.before!==undefined;
    $('werBefore').hidden=!prior;
    $('werValue').textContent=result?percent(result.errors/result.count):'—';
    $('werLine').hidden=!result;
    $('werComparison').hidden=!prior;
    if (result) {
      $('werLine').textContent=strings.werLine(result.errors,result.count,percent(result.errors/result.count));
      if (prior) {
        const previous=percent(result.before/result.count);
        $('werBefore').textContent=previous+' →';
        $('werComparison').textContent=strings.werComparison(previous);
      }
    }
    $('werInfo').textContent=result?strings.werInfo:strings.werUnavailable;
    button.removeAttribute('aria-busy');
  }
  async function update(parts,first) {
    if (!assets || !parts || job?.parts===parts) return;
    cancel();
    const request=job={parts};
    // Reserve the final position of Improve even on narrow screens.
    button.setAttribute('aria-busy','true');
    button.hidden=false;
    const ready=await assets;
    if (job!==request) return;
    if (!ready) return display(null);
    const url=URL.createObjectURL(new Blob([ready.code],{type:'text/javascript'}));
    function done(result) {
      request.worker?.terminate();
      request.worker=undefined;
      if (request===job) display(result);
    }
    try {
      const worker=request.worker=new Worker(url);
      worker.onmessage=({data})=>done(data);
      worker.onerror=worker.onmessageerror=()=>done(null);
      worker.postMessage({reference:ready.reference,current:transcript(parts),original:transcript(first)});
    } catch { done(null); }
    finally { URL.revokeObjectURL(url); }
  }
  return {prepare,reset,update};
}
