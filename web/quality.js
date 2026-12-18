import { strings } from './i18n.js';
import { locale } from './languages.js';
import { clock } from './export.js';
import { personalDictionary } from './personal.js';
import { applyDictionary, applySuggestions, correctWords, keepCorrections, spellingKey } from './dictionary.js';
import { suggestWords } from './suggestions.js';
import { needsReview, nextReview, visitSpeaker } from './reader.js';

const $ = id => document.getElementById(id);
const language = () => $('language').value;
const languageName = () => $('language').selectedOptions[0].text;
const dictionary = $('dictionaryDialog');
const wordDialog = $('wordDialog');
const improve = $('improve');
const player = $('player');
const value = $('wordValue');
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
  let draft, initial, code, history, initialHistory;
  const count=$('dictionaryCount');
  const entries=$('learnedList');
  const observed=$('observedWords');
  const filter=$('observedFilter'), batch=36;
  let limit;
  filter.placeholder=strings.filterWords;
  const rememberHistory=$('rememberHistory');
  terms.placeholder=strings.dictionaryExample;
  const refresh=()=>{
    let size=0;
    try {
      const db=store(),code=language();
      const {dictionary,vocabulary}=db.get(code), observed=db.history(code);
      const lang=locale(code);
      const labels=new Set(dictionary.map(s=>spellingKey(s.split('|',1)[0].trim(),lang)));
      for (const entry of vocabulary) labels.add(spellingKey(entry.text,lang));
      if (observed.enabled) for (const word of observed.words) labels.add(spellingKey(word,lang));
      size=labels.size;
    } catch { /* An unavailable store is explained when the editor opens. */ }
    count.textContent=size;
    count.hidden=!size;
    $('openDictionary').title=strings.personalDictionary+(size?' · '+size:'');
  };
  function removeButton(label,action) {
    const button=document.createElement('button');
    button.type='button';
    button.title=label;
    button.setAttribute('aria-label',label);
    button.append(dictionary.querySelector('[data-dismiss] svg').cloneNode(true));
    button.onclick=action;
    return button;
  }
  function renderHistory() {
    observed.replaceChildren();
    const words=history.words;
    $('observed').hidden=!words.length;
    $('observedTitle').textContent=strings.observed(languageName(),words.length);
    if (!$('observed').open || !words.length) return;
    const lang=locale(code);
    const query=spellingKey(filter.value.trim(),lang);
    filter.hidden=words.length<=batch && !query;
    const matches=words.filter(word=>!query || spellingKey(word,lang).includes(query));
    $('moreWords').hidden=matches.length<=limit;
    if (!matches.length) observed.textContent=strings.noWords;
    for (const [i,word] of matches.slice(0,limit).entries()) {
      const button=removeButton(strings.forgetWord(word),()=>{
        words.splice(words.indexOf(word),1);
        renderHistory();
        (observed.children[Math.min(i,observed.children.length-1)]??(words.length?filter:rememberHistory)).focus();
      });
      const label=document.createElement('bdi');
      label.textContent=word;
      button.prepend(label);
      observed.append(button);
    }
  }
  filter.oninput=()=>{
    limit=batch;
    renderHistory();
    $('observed').scrollIntoView({block:'nearest'});
  };
  filter.onkeydown=event=>{
    if (event.key==='Enter') event.preventDefault();
  };
  $('moreWords').onclick=()=>{limit+=batch;renderHistory()};
  $('forgetHistory').onclick=()=>{
    history.words=[];
    renderHistory();
    rememberHistory.focus();
  };
  $('observed').ontoggle=event=>{
    if (!dictionary.open || !event.target.open) return;
    renderHistory();
    event.target.scrollIntoView({block:'nearest'});
  };
  function render() {
    entries.replaceChildren();
    $('learned').hidden=!draft.length;
    $('learnedTitle').textContent=strings.learned(languageName());
    for (const [i,{text}] of draft.entries()) {
      const li=document.createElement('li');
      const spelling=document.createElement('bdi');
      spelling.textContent=text;
      const remove=removeButton(strings.forgetWord(text),()=>{
        draft.splice(i,1);
        render();
        (entries.children[Math.min(i,draft.length-1)]?.querySelector('button')??terms).focus();
      });
      li.append(spelling,remove);
      entries.append(li);
    }
  }
  $('openDictionary').onclick=()=>{
    code=language();
    report('dictionaryError');
    $('saveDictionary').disabled=false;
    try {
      const db=store(), saved=db.get(code);
      initial=JSON.stringify(saved);
      draft=saved.vocabulary;
      terms.value=saved.dictionary.join('\n');
      history=db.history(code);
      initialHistory=JSON.stringify(history);
      rememberHistory.checked=history.enabled;
      $('observed').open=false;
      filter.value='';
      limit=batch;
      $('history').hidden=false;
      renderHistory();
    } catch (e) {
      draft=[];terms.value='';
      $('saveDictionary').disabled=true;
      $('history').hidden=true;
      report('dictionaryError',e);
    }
    render();
    dictionary.showModal();
    $('dictionaryFields').scrollTop=0;
    terms.setSelectionRange(0,0);
    terms.scrollTop=0;
  };
  $('dictionaryForm').onsubmit=e=>{
    e.preventDefault();
    try {
      const db=store();
      history.enabled=rememberHistory.checked;
      const historyChanged=JSON.stringify(history)!==initialHistory;
      if (JSON.stringify(db.get(code))!==initial || (historyChanged && JSON.stringify(db.history(code))!==initialHistory)) {
        $('dictionaryError').textContent=strings.dictionaryChanged;
        $('dictionaryError').hidden=false;
        return;
      }
      const list=[...new Set(terms.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];
      const revised=JSON.stringify({dictionary:list,vocabulary:draft});
      if (revised!==initial) {
        db.save(code,list,draft);
        initial=revised;
        refresh();
      }
      if (historyChanged) {
        db.setHistory(code,history);
        refresh();
      }
      dictionary.close();
    } catch (error) { report('dictionaryError',error); }
  };
  dictionary.addEventListener('close',()=>{
    if (dictionary.open) return;
    terms.value='';
    entries.replaceChildren();
    observed.replaceChildren();
    filter.value='';
    draft=initial=history=initialHistory=null;
  });
  addEventListener('storage',refresh);
  $('language').addEventListener('change',refresh);
  refresh();
  return refresh;
}

export function initQuality({replace,refine,stop}) {
  const refresh=setupDictionary();
  let recording, original, target, splitting, locked=false, busy=false, preview;
  const listen=$('listenWord'), compare=listen.cloneNode(true);
  compare.id='listenSource';
  let after=0;
  for (const b of document.querySelectorAll('.editor [data-dismiss]')) b.onclick=()=>b.closest('dialog').close();
  function options() {
    let plan;
    try { plan=store().get(language()); }
    catch { plan={}; }
    return {...plan,wordScores:true};
  }
  function completeWords(parts,file) {
    const code=language();
    let history;
    try { history=store().history(code); }
    catch { /* In-file matches also work with site storage blocked. */ }
    const {suggestions,learned,strong,checks}=suggestWords(parts,{
      ...options(),language:code,knownWords:history?.enabled?history.words:[],
      strong:history?.enabled?history.strong:[]
    });
    if (file && history?.enabled && learned.length) {
      try {
        store().observe(code,learned,strong,file.size);
        refresh();
      }
      catch { /* A quota error must never interrupt playback or export. */ }
    }
    if (!suggestions.size && !checks.size) return parts;
    return parts.map((part,i)=>{
      const next=applySuggestions(part,suggestions,checks);
      return next===part?part:identifyWindow(next,i);
    });
  }
  function render() {
    $('quality').hidden=!recording || (locked && !busy);
    if (!recording) return;
    improve.hidden=!recording.file;
    let n=0,automatic=0;
    for(const part of recording.parts) for(const word of part.words) {
      if (needsReview(word)) n++;
      if (word.replacement?.automatic) automatic++;
    }
    $('reviewWords').hidden=!n;
    $('reviewWords').disabled=busy;
    $('reviewCount').textContent=n;
    $('reviewHint').textContent=busy?'':automatic?strings.automaticCount(automatic):n?strings.reviewHint:strings.editHint;
    improve.dataset.mode=busy?'cancel':original?'undo':'improve';
    improve.querySelector('span').textContent=busy?strings.cancel:original?strings.undoImprovement:strings.improve;
    improve.title=busy?strings.cancel:original?strings.undoImprovement:strings.improveHint;
    $('refineProgress').textContent=busy?strings.improving:original?strings.improved:'';
  }
  function showListening(button,playing) {
    button.toggleAttribute('data-playing',playing);
    button.title=playing?strings.pause:button===compare?strings.compareWord:strings.listen;
    button.setAttribute('aria-label',button.title+' · '+button.querySelector('span').textContent);
  }
  function stopListening() {
    if (!preview) return;
    player.pause();
    showListening(preview.button,false);
    preview=null;
  }
  player.addEventListener('timeupdate',()=>{
    if (preview && player.currentTime>=preview.end) stopListening();
  });
  player.addEventListener('ended',stopListening);
  function preparePreview(button,{start,end}) {
    button.querySelector('span').textContent=clock(start);
    button.disabled=$('play').disabled;
    showListening(button,false);
    button.onclick=()=>{
      const same=preview?.button===button;
      stopListening();
      if (same) return;
      preview={button,end:end+.75};
      visitSpeaker(Math.max(0,start-.7));
      showListening(button,true);
      if (player.paused) $('play').click();
    };
  }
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
    target={part,index:word.ordinal,count,source:source??text,start:word.start,end:last.end};
    value.value=suggest && count===suggest.count?suggest.text:text;
    value.lang=locale(language());
    const origin=$('wordSource');
    origin.textContent=applied?.automatic ? strings.automaticWord :
      suggest?.source==='variant' ? strings.variant :
      suggest?.source==='recording' ? strings.fromRecording :
      suggest?.source==='history' ? strings.fromHistory : suggest ? strings.fromDictionary : '';
    if (suggest?.source==='recording' || suggest?.source==='variant') {
      preparePreview(compare,suggest);
      origin.append(compare);
    }
    origin.hidden=!origin.textContent;
    $('acceptWord').hidden=Boolean(applied?.automatic);
    report('wordError');
    const mark=document.createElement('mark');
    mark.textContent=text;
    const context=$('wordContext');
    context.lang=locale(language());
    context.replaceChildren(item.text.slice(item.words[Math.max(0,first-4)].from,word.from),mark,
      item.text.slice(last.to,item.words[Math.min(item.words.length-1,first+count+3)].to));
    preparePreview(listen,target);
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
    $('wordSource').textContent='';
    $('wordContext').replaceChildren();
  });
  function commit(keep) {
    if (!recording || !target || locked) return;
    const {part,index,count,source,end}=target;
    const correction=value.value.trim().normalize('NFC');
    try {
      let revised, plan;
      if (keep) {
        const words=part.words.slice();
        const confirmed=words.slice(index,index+count).map(w=>part.text.slice(w.from,w.to).toLowerCase());
        for (let i=index;i<index+count;i++) {
          words[i]={...words[i],reviewed:true,corrected:words[i].corrected ?? confirmed};
          delete words[i].suggestion;
        }
        revised={...part,words};
      } else {
        revised=correctWords(part,index,count,correction,splitting,source);
        try {
          plan=store().learn(language(),source,correction);
          refresh();
        } catch (error) {
          $('notice').textContent=strings.unsavedWord+errorMessage(error);
          $('notice').hidden=false;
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
      if (plan) {
        for (const doc of [recording,original]) {
          if (!doc) continue;
          doc.parts=doc.parts.map((p,i)=>{
            const next=applyDictionary(p,plan,splitting,correction);
            return next===p?p:identifyWindow(next,i);
          });
        }
      }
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
    recording={...next,parts:completeWords(parts)};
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
    recording={file,parts:completeWords(parts,file),stats};
    if (recording.parts!==parts) replace({parts:recording.parts});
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
