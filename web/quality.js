import { strings } from './i18n.js';
import { locale } from './languages.js';
import { clock } from './export.js';
import { personalDictionary } from './personal.js';
import { correctWords, keepCorrections } from './dictionary.js';
import { needsReview, nextReview, visitSpeaker } from './reader.js';

const $ = id => document.getElementById(id);
const language = () => $('language').value;
const languageName = () => $('language').selectedOptions[0].text;
const dictionary = $('dictionaryDialog');
const wordDialog = $('wordDialog');
const improve = $('improve');
const player = $('player');
const value = $('wordValue');
const remember = $('rememberWord');
const terms = $('dictionaryTerms');
const store = () => personalDictionary(window.localStorage);
const errorMessage = e => {
  if (e instanceof RangeError) return strings.dictionaryLarge;
  if (/Conflicting/.test(e.message)) return strings.dictionaryConflict;
  if (/Invalid dictionary|Invalid correction/.test(e.message)) return strings.dictionaryInvalid;
  return strings.dictionaryStorage;
};
function report(id,error) {
  const area=$(id);
  area.hidden=!error;
  area.textContent=error ? errorMessage(error) : '';
}

// Word offsets become relative to each speaker turn. Keep an independent
// link to the original ASR window for editing and re-labelling.
export function identifyWindow(part,index) {
  part.windowIndex=index;
  for (let i=0;i<part.words.length;i++) part.words[i].ordinal=i;
  return part;
}

function setupDictionary() {
  let draft, initial, code;
  const count=$('dictionaryCount');
  const entries=$('learnedList');
  terms.placeholder=strings.dictionaryExample;
  const refresh=()=>{
    let size=0;
    try {
      const {dictionary,replacements}=store().get(language());
      size=dictionary.length+replacements.length;
    } catch { /* An unavailable store is explained when the editor opens. */ }
    count.textContent=size;
    count.hidden=!size;
    $('openDictionary').title=strings.personalDictionary+(size?' · '+size:'');
  };
  function render() {
    entries.replaceChildren();
    $('learned').hidden=!draft.length;
    $('learnedTitle').textContent=strings.learned(languageName());
    for (const [i,{from,to}] of draft.entries()) {
      const li=document.createElement('li');
      const heard=document.createElement('bdi'), spelling=document.createElement('bdi');
      heard.textContent=from;
      spelling.textContent=to;
      const remove=document.createElement('button');
      remove.type='button';
      remove.title=strings.forgetRule(from);
      remove.setAttribute('aria-label',remove.title);
      remove.append(dictionary.querySelector('[data-dismiss] svg').cloneNode(true));
      remove.onclick=()=>{
        draft.splice(i,1);
        render();
        (entries.children[Math.min(i,draft.length-1)]?.querySelector('button')??terms).focus();
      };
      li.append(heard,document.createTextNode('→'),spelling,remove);
      entries.append(li);
    }
  }
  $('openDictionary').onclick=()=>{
    code=language();
    report('dictionaryError');
    $('saveDictionary').disabled=false;
    try {
      const saved=store().get(code);
      initial=JSON.stringify(saved);
      draft=saved.replacements;
      terms.value=saved.dictionary.join('\n');
    } catch (e) {
      draft=[];terms.value='';
      $('saveDictionary').disabled=true;
      report('dictionaryError',e);
    }
    render();
    dictionary.showModal();
    terms.setSelectionRange(0,0);
    terms.scrollTop=0;
  };
  $('dictionaryForm').onsubmit=e=>{
    e.preventDefault();
    try {
      const db=store();
      if (JSON.stringify(db.get(code))!==initial) {
        $('dictionaryError').textContent=strings.dictionaryChanged;
        $('dictionaryError').hidden=false;
        return;
      }
      const list=terms.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      db.save(code,[...new Set(list)],draft);
      refresh();
      dictionary.close();
    } catch (error) { report('dictionaryError',error); }
  };
  dictionary.addEventListener('close',()=>{
    if (dictionary.open) return;
    terms.value='';
    entries.replaceChildren();
    draft=initial=null;
  });
  addEventListener('storage',refresh);
  $('language').addEventListener('change',refresh);
  refresh();
  return refresh;
}

export function initQuality({replace,refine,stop}) {
  const refresh=setupDictionary();
  let recording, original, target, splitting, locked=false, busy=false, previewEnd;
  let after=0;
  for (const b of document.querySelectorAll('.editor [data-dismiss]')) b.onclick=()=>b.closest('dialog').close();
  function options() {
    let plan;
    try { plan=store().get(language()); }
    catch { plan={}; }
    return {...plan,wordScores:true};
  }
  function render() {
    $('quality').hidden=!recording || (locked && !busy);
    if (!recording) return;
    improve.hidden=!recording.file;
    let n=0;
    for(const part of recording.parts) for(const word of part.words) if(needsReview(word)) n++;
    $('reviewWords').hidden=!n;
    $('reviewWords').disabled=busy;
    $('reviewCount').textContent=n;
    $('reviewHint').textContent=busy?'':n?strings.reviewHint:strings.editHint;
    improve.dataset.mode=busy?'cancel':original?'undo':'improve';
    improve.querySelector('span').textContent=busy?strings.cancel:original?strings.undoImprovement:strings.improve;
    improve.title=busy?strings.cancel:original?strings.undoImprovement:strings.improveHint;
    $('refineProgress').textContent=busy?strings.improving:original?strings.improved:'';
  }
  function showListening(playing) {
    const button=$('listenWord');
    button.toggleAttribute('data-playing',playing);
    button.title=playing?strings.pause:strings.listen;
    button.setAttribute('aria-label',button.title+' · '+button.querySelector('span').textContent);
  }
  function stopListening() {
    if (previewEnd!==undefined) player.pause();
    previewEnd=undefined;
    showListening(false);
  }
  player.addEventListener('timeupdate',()=>{
    if (previewEnd!==undefined && player.currentTime>=previewEnd) stopListening();
  });
  player.addEventListener('ended',stopListening);
  $('listenWord').onclick=()=>{
    if (previewEnd!==undefined) return stopListening();
    const {start,end}=target;
    previewEnd=end+.75;
    visitSpeaker(Math.max(0,start-.7));
    showListening(true);
    if (player.paused) $('play').click();
  };
  function edit(item,word) {
    if (locked || !recording || busy || wordDialog.open) return false;
    const part=recording.parts[item.windowIndex];
    if (!part?.words[word.ordinal]) return false;
    let first=item.words.indexOf(word);
    // Editing a learned expansion should update its original rule, not
    // create a second rule that would require a cascading substitution.
    const applied=word.replacement;
    const suggest=word.suggestion;
    let count=1, source;
    if (applied && first>=applied.offset && first-applied.offset+applied.count<=item.words.length) {
      first-=applied.offset;
      count=applied.count;
      source=applied.from;
      word=item.words[first];
    } else if (suggest && first+suggest.count<=item.words.length) count=suggest.count;
    const last=item.words[first+count-1];
    const text=item.text.slice(word.from,last.to);
    target={part,index:word.ordinal,count,text,source:source??text,start:word.start,end:last.end};
    value.value=suggest && count===suggest.count?suggest.text:text;
    value.lang=locale(language());
    remember.checked=false;
    report('wordError');
    const mark=document.createElement('mark');
    mark.textContent=text;
    const context=$('wordContext');
    context.lang=locale(language());
    context.replaceChildren(item.text.slice(item.words[Math.max(0,first-4)].from,word.from),mark,
      item.text.slice(last.to,item.words[Math.min(item.words.length-1,first+count+3)].to));
    $('rememberHint').textContent=strings.rememberHint(target.source,languageName());
    $('listenWord').querySelector('span').textContent=clock(word.start);
    showListening(false);
    $('listenWord').disabled=$('play').disabled;
    player.pause();
    wordDialog.showModal();
    value.select();
    return true;
  }
  wordDialog.addEventListener('close',()=>{
    if (wordDialog.open) return;
    stopListening();
    value.value='';
    target=null;
    $('wordContext').replaceChildren();
    $('rememberHint').textContent='';
  });
  function commit(keep) {
    if (!recording || !target || locked) return;
    const {part,index,count,text,source,end}=target;
    const correction=value.value.trim().normalize('NFC');
    try {
      let revised;
      const changed=!keep && text!==correction;
      if (!changed) {
        const words=part.words.slice();
        const confirmed=words.slice(index,index+count).map(w=>part.text.slice(w.from,w.to).toLowerCase());
        for (let i=index;i<index+count;i++) {
          words[i]={...words[i],reviewed:true,corrected:words[i].corrected ?? confirmed};
          delete words[i].suggestion;
        }
        revised={...part,words};
      } else {
        revised=correctWords(part,index,count,correction,splitting,remember.checked?source:undefined);
        if (remember.checked) {
          store().learn(language(),source,correction);
          refresh();
        }
      }
      after=end;
      const parts=recording.parts.slice();
      parts[part.windowIndex]=identifyWindow(revised,part.windowIndex);
      if (original) {
        const i=part.windowIndex;
        const synced=keepCorrections(revised,original.parts[i],splitting,revised.words[index].corrected);
        original.parts[i]=identifyWindow(synced,i);
      }
      recording={...recording,parts};
      wordDialog.close();
      replace(recording);
      render();
    } catch(e) { report('wordError',e); }
  }
  $('acceptWord').onclick=()=>commit(true);
  $('wordForm').onsubmit=e=>{e.preventDefault();commit(false)};
  $('reviewWords').onclick=()=>nextReview(after);
  function switchTo(next) {
    if (next.parts.length!==recording.parts.length ||
        next.parts.some((s,i)=>s.start!==recording.parts[i].start || s.end!==recording.parts[i].end)) {
      throw Error('Different audio timeline');
    }
    const parts=next.parts.map((s,i)=>identifyWindow(keepCorrections(recording.parts[i],s,splitting),i));
    if (!parts.some(p=>p.text)) throw Error('No improved speech');
    recording={...next,parts};
    after=0;
    replace(recording);
  }
  improve.onclick=()=>{
    if (busy) return stop();
    if (!recording?.file || locked) return;
    if (original) {
      recording=original;
      original=null;
      after=0;
      replace(recording);
      render();
    } else refine(recording.file);
  };
  function ready(file,parts,stats) {
    locked=true;
    splitting=new Intl.Segmenter(locale(language()),{granularity:'word'});
    recording={file,parts,stats};
    original=null;
    after=0;
  }
  function reset() {
    if (wordDialog.open) wordDialog.close();
    if (dictionary.open) dictionary.close();
    stopListening();
    target=recording=original=splitting=null;
    after=0;
    locked=busy=false;
    render();
  }
  return {
    edit,options,ready,reset,
    suspend(refining=false) { locked=true;busy=refining;render(); },
    resume() { locked=busy=false;render(); },
    progress(seconds) {
      if (busy) $('refineProgress').textContent=strings.improving+' · '+strings.percent(Math.min(1,seconds/recording.stats.duration));
    },
    improved({segments,duration,computeMs,backend,fallback,cpuWorkers}) {
      const previous=recording;
      switchTo({file:recording.file,parts:segments,stats:{duration,computeMs,backend,fallback,cpuWorkers}});
      original=previous;
    }
  };
}
