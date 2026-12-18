import {clock} from './export.js';
import {strings} from './i18n.js';
import {labelSpeakers} from './speaker-text.js';

const $=id=>document.getElementById(id);

// A draft is replaceable. Only confirmed windows are handed to the document,
// search, vocabulary and correction tools. Voice IDs can change independently.
function preview(windows) {
  const pane=$('livePane'), text=$('liveText'), follow=$('liveFollow');
  const status=$('liveStatus'), count=$('liveSpeakerCount');
  let frame, draft=[], turns=[], dirty=true, failed=false;
  let stableRows=0, lastSpeaker;
  function end() {
    pane.scrollTop=pane.scrollHeight;
    follow.hidden=true;
  }
  pane.onscroll=()=>{ follow.hidden=pane.scrollHeight-pane.clientHeight-pane.scrollTop<32; };
  const resize=new ResizeObserver(()=>{ if (follow.hidden) end(); });
  resize.observe(pane);
  follow.onclick=()=>{
    pane.focus({preventScroll:true});
    end();
  };
  $('liveTranscript').hidden=false;
  status.hidden=count.hidden=follow.hidden=true;
  const label=parts=>turns.length ? labelSpeakers(parts,turns) : parts;
  function draw() {
    frame=0;
    const following=follow.hidden;
    let index=dirty ? 0 : stableRows;
    let previous=dirty ? undefined : lastSpeaker;
    if (dirty) {
      render(label(windows),false);
      stableRows=index;
      lastSpeaker=previous;
      dirty=false;
    }
    render(label(draft),true);
    while (text.childElementCount>index) text.lastChild.remove();
    if (!failed) status.hidden=index>0;
    if (following) end();

    function render(parts,partial) {
      for (const part of parts) add(part,partial);
    }
    function add(part,partial) {
      if (!part.text) return;
      const speaker=part.speaker!==previous ? part.speaker : undefined;
      previous=part.speaker;
      const old=text.children[index++];
      if (old && old.entry.start===part.start && old.entry.text===part.text &&
          old.voice===speaker && old.classList.contains('draft')===partial) return;
      const row=document.createElement('p');
      row.entry=part;
      row.voice=speaker;
      row.classList.toggle('draft',partial);
      const time=document.createElement('time');
      time.textContent=clock(part.start);
      const body=document.createElement('span');
      if (speaker) {
        const name=document.createElement('strong');
        name.textContent=strings.speaker(speaker);
        name.dataset.speaker=speaker;
        name.style.setProperty('--voice',speaker-1);
        body.append(name);
      }
      body.append(part.text);
      row.append(time,body);
      if (old) old.replaceWith(row);
      else text.append(row);
    }
  }
  function schedule() {
    frame ||= requestAnimationFrame(draw);
  }
  function message(value) {
    if (status.textContent!==value) status.textContent=value;
    status.hidden=!failed && text.childElementCount>0;
  }
  message(strings.loading);
  return {
    partial(parts) {
      draft=parts;
      schedule();
    },
    progress(data) {
      if (data.type==='download') message(strings.downloading+' · '+strings.percent(data.loaded/data.total));
      if (data.type==='loading') message(strings.loading);
      if (data.type==='ready') message(strings.listening);
      if (data.type==='segment') {
        draft=draft.filter(part=>part.start>=data.end);
        // Announce a confirmed phrase once, never every revision.
        if (data.text) $('livePhrase').textContent=data.text;
        dirty=true;
        schedule();
      }
    },
    voices({speakerCount,turns:next}) {
      const several=speakerCount>1;
      if (!several && !turns.length) return;
      count.hidden=!several;
      const label=several ? strings.detected(speakerCount) : '';
      if (count.textContent!==label) count.textContent=label;
      turns=several ? next : [];
      dirty=true;
      schedule();
    },
    fail(retry) {
      failed=true;
      message(retry ? strings.liveRetry : strings.liveUnavailable);
    },
    close() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      pane.onscroll=follow.onclick=null;
      $('liveTranscript').hidden=true;
      text.replaceChildren();
      status.textContent=count.textContent=$('livePhrase').textContent='';
      return draft.map(part=>part.text).filter(Boolean).join(' ');
    }
  };
}

export function liveTranscript(asr,audio,options,networkError) {
  const windows=[];
  const view=preview(windows);
  let target, phase, recognized, voices, retry=false;
  function forward(data) {
    if (data.type==='segment') target.onWaveform(data);
    target.onProgress(data);
  }
  const start=()=>asr.transcribe(audio,{
    ...options,diarization:true,
    onPartial(parts) {
      if (!target && !options.signal.aborted) view.partial(parts);
    },
    onProgress(data) {
      if (options.signal.aborted) return;
      if (target) return forward(data);
      if (data.type==='segment') windows.push(data);
      else if (data.type==='transcribed') recognized=data;
      else phase=data;
      view.progress(data);
    },
    onSpeakerProgress(data) {
      if (options.signal.aborted) return;
      if (data.type==='partial') {
        if (!target) view.voices(data);
      } else if (target) target.onSpeakerProgress(data);
      else voices=data;
    }
  });
  // A network or model failure must never stop the microphone. Surface
  // the error now and again with the downloadable WAV when the take ends.
  const result=start();
  result.catch(error=>{
    if (target || options.signal.aborted) return;
    retry=!windows.length && phase?.type!=='ready' && networkError(error);
    view.fail(retry);
  });
  options.signal.addEventListener('abort',view.close,{once:true});
  return (file,callbacks)=>{
    target=callbacks;
    options.signal.removeEventListener('abort',view.close);
    const lastWords=view.close();
    // For a short take, keep the words visible while the last model call
    // finishes. Search and export see only confirmed segments.
    if (lastWords && !windows.some(part=>part.text)) $('waiting').textContent=lastWords;
    target.onAudio(file);
    // A first-use download may fail long before Stop. Retry a failed load
    // once on the same source. Never re-run a partially recognized take.
    if (retry) return start();
    if (voices) target.onSpeakerProgress(voices);
    if (phase) forward(phase);
    for (const part of windows) forward(part);
    if (recognized) forward(recognized);
    return result;
  };
}
