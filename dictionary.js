import { locale } from './languages.js';
import { wordUnits } from './timing.js';

// A dictionary is local to one recognition request. The SDK has no access
// to the app's personal storage. Never treat a pronunciation as a command
// to replace an ordinary word with a similar sound.
export const MAX_FORMS = 512;
export function spellingKey(value,lang) {
  const text=value.normalize('NFKC');
  const lower=lang==='tr'||lang==='az'||lang==='lt'?text.toLocaleLowerCase(lang):text.toLowerCase();
  return lower.replaceAll('ς','σ').replace(/\s+/gu,' ');
}
const split = (segmenter, text) => Array.from(wordUnits(text,segmenter));
const valid = s => typeof s==='string' && s.length<=96 && s.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s);

export function dictionaryPlan(language, dictionary = [], replacements = []) {
  if (!Array.isArray(dictionary) || !Array.isArray(replacements))
    throw TypeError('Expected dictionary and replacements arrays');
  if (!dictionary.length && !replacements.length) return null;
  if (dictionary.length+replacements.length>MAX_FORMS) throw RangeError('Dictionary too large');
  const lang = locale(language);
  const segmenter = new Intl.Segmenter(lang, {granularity:'word'});
  const hints = new Set(), rules = new Map(), seen = new Map();
  function check(value) {
    if (!valid(value)) throw TypeError('Invalid dictionary entry');
    const units=split(segmenter,value);
    if (!units.length || units.length>12) throw TypeError('Invalid dictionary entry');
    return units;
  }
  function add(source,text,action) {
    const units=check(source);
    const key=spellingKey(source,lang);
    const previous=seen.get(key);
    if (previous && previous.text!==text && action!=='replace') throw TypeError('Conflicting dictionary entries');
    // A confirmed replacement must always be addressable by its word cues.
    if (units[0].index || units.at(-1).index+units.at(-1).segment.length!==source.length) {
      if (action==='replace') throw TypeError('Invalid dictionary entry');
      return;
    }
    const first=spellingKey(units[0].segment,lang);
    if (!rules.has(first)) rules.set(first,[]);
    const list=rules.get(first);
    if (previous) {
      if (action!=='replace') return;
      list.splice(list.indexOf(previous),1);
    }
    const rule={key,text,action,count:units.length};
    list.push(rule);
    seen.set(key,rule);
  }
  for (const line of dictionary) {
    if (typeof line!=='string' || line.length>1024 || /[\r\n]/.test(line)) throw TypeError('Invalid dictionary entry');
    const forms=line.split('|').map(s=>s.trim().normalize('NFC'));
    for (const [i,form] of forms.entries()) {
      add(form,forms[0],i?'suggest':'case');
      hints.add(form);
    }
  }
  for (const rule of replacements) {
    const {from,to}=rule ?? {};
    check(to);
    add(from,to,'replace');
    // An earlier recognition mistake is not itself a preferred spelling.
    hints.add(to);
  }
  const terms=[...hints].join('\n');
  if (hints.size>MAX_FORMS || terms.length>8192) throw RangeError('Dictionary too large');
  for (const list of rules.values()) list.sort((a,b)=>b.count-a.count);
  return {lang,terms,rules};
}

// Replace only the specified cues. Timing outside their original interval
// is untouched. Offsets stay in UTF-16, including scripts without spaces.
function rewrite(part, edits, segmenter) {
  const words=[];
  let text='', offset=0, i=0;
  function copyUntil(index) {
    const delta=text.length-offset;
    while (i<index) {
      const w=part.words[i];
      const next={...w,from:w.from+delta,to:w.to+delta};
      if (w.suggestion && i+w.suggestion.count>index) delete next.suggestion;
      words.push(next);
      i++;
    }
  }
  for (const edit of edits) {
    const {index,count,value}=edit;
    const first=part.words[index], last=part.words[index+count-1];
    copyUntil(index);
    text+=part.text.slice(offset,first.from);
    if (edit.suggestion) {
      const delta=text.length-first.from;
      words.push({...first,from:text.length,to:first.to+delta,suggestion:edit.suggestion});
      text+=part.text.slice(first.from,first.to);
      offset=first.to;
      i=index+1;
      continue;
    }
    const units=edit.units ?? split(segmenter,value);
    if (!units.length || (!edit.units && units.length>12)) throw TypeError('Invalid dictionary entry');
    const at=k=>first.start+(last.end-first.start)*k/units.length;
    units.forEach((unit,k)=>{
      // Keep punctuation belonging to an edited label, e.g. .NET or C++,
      // attached to that label on a subsequent edit.
      const from=text.length+(k===0 ? 0 : unit.index);
      const to=text.length+(k+1===units.length ? value.length : unit.index+unit.segment.length);
      const word=edit.spelling && units.length===count
        ? {...part.words[index+k],from,to}
        : {from,to,start:at(k),end:k+1===units.length?last.end:at(k+1)};
      if (edit.manual) word.corrected=edit.manual;
      if (edit.replacement) word.replacement={from:edit.replacement,offset:k,count:units.length};
      if (edit.automatic) word.replacement.automatic=true;
      words.push(word);
    });
    text+=value;
    offset=last.to;
    i=index+count;
  }
  copyUntil(part.words.length);
  return {...part,words,text:text+part.text.slice(offset)};
}

// Contextual decisions always concern one cue. Reuse the dictionary splice
// so search, speaker turns and exports all see exactly the same offsets.
export function applySuggestions(part,suggestions) {
  const edits=[];
  for (let index=0;index<part.words.length;index++) {
    const w=part.words[index], hint=suggestions.get(w);
    if (!hint) continue;
    if (hint.automatic) {
      edits.push({index,count:1,value:hint.text,units:[{index:0,segment:hint.text}],
        automatic:true,replacement:part.text.slice(w.from,w.to)});
    } else edits.push({index,count:1,suggestion:{...hint,count:1}});
  }
  return edits.length ? rewrite(part,edits) : part;
}

// A remembered edit can supersede other automatic changes in the open
// document. Match their original cue, never the resulting display text.
export function overrideAutomatic(part,from,to,segmenter) {
  const edits=[];
  for (const [index,w] of part.words.entries()) {
    if (!w.replacement?.automatic || w.replacement.from!==from || w.corrected || w.reviewed) continue;
    edits.push({index,count:1,value:to,replacement:from,manual:[from.toLowerCase()]});
  }
  return edits.length ? rewrite(part,edits,segmenter) : part;
}

export function correctWords(part,index,count,replacement,segmenter,rememberedFrom) {
  if (!Number.isInteger(index) || index<0 || !Number.isInteger(count) || count<1 ||
      index+count>part.words.length || !valid(replacement)) throw TypeError('Invalid correction');
  const manual=part.words[index].corrected ?? part.words.slice(index,index+count)
    .map(w=>part.text.slice(w.from,w.to).toLowerCase());
  return rewrite(part,[{index,count,value:replacement.trim().normalize('NFC'),manual,replacement:rememberedFrom}],segmenter);
}

// A word added by beam search can be completely missing in the original.
// On undo carry only the edited interval back, keeping the surrounding prose.
function restoreEdit(before,after,first,last,units,segmenter) {
  const span=before.words.slice(first,last+1);
  const start=span[0], end=span.at(-1);
  const value=before.text.slice(start.from,end.to);
  let index=after.words.findIndex(w=>w.end>start.start);
  if (index<0) index=after.words.length;
  const next=after.words[index];
  if (next && next.start<end.end) {
    return rewrite(after,[{index,count:1,value,units,manual:start.corrected,replacement:start.replacement?.from}],segmenter);
  }
  const pos=next?.from ?? after.words.at(-1)?.to ?? 0;
  const separate=!/^(zh|ja|th|km|lo|my)(-|$)/u.test(segmenter.resolvedOptions().locale);
  const prefix=separate && !next && pos ? ' ' : '';
  const inserted=prefix+value+(separate && next?' ':'');
  const shift=(word,n)=>({...word,from:word.from+n,to:word.to+n});
  return {...after,text:after.text.slice(0,pos)+inserted+after.text.slice(pos),words:[
    ...after.words.slice(0,index),
    ...span.map(w=>shift(w,pos+prefix.length-start.from)),
    ...after.words.slice(index).map(w=>shift(w,inserted.length))
  ]};
}

// Improvement decodes the same bounded audio windows. Re-anchor edits to
// their sound interval, not a character offset that may now refer to another
// word. Never discard an edited passage when the new cues are ambiguous.
export function keepCorrections(before,after,segmenter,only) {
  if (!before.words.some(w=>w.corrected)) return after;
  if (!after.words.length && !only) return before;
  const edits=[];
  const labels=after.words.map(w=>after.text.slice(w.from,w.to).toLowerCase());
  let cursor=0;
  for (let i=0;i<before.words.length;i++) {
    const start=before.words[i];
    if (!start.corrected || (only && start.corrected!==only)) continue;
    const original=i;
    while (before.words[i+1]?.corrected===start.corrected) i++;
    const last=before.words[i];
    const value=before.text.slice(start.from,last.to);
    // One frame may emit several words. Prefer unchanged neighbours to
    // break ties, including when a one-word correction expanded to a name.
    function nearest(word,from,expected,phrase) {
      let best=-1, distance=Infinity;
      for (let k=from;k<after.words.length;k++) {
        const w=after.words[k];
        if (w.start>word.start+.48) break;
        const d=Math.abs(w.start-word.start);
        if (d>.48 || (phrase && !phrase.every((label,j)=>labels[k+j]===label))) continue;
        if (d<distance || (d===distance && Math.abs(k-expected)<Math.abs(best-expected))) {
          distance=d;
          best=k;
        }
      }
      return best;
    }
    const units=before.words.slice(original,i+1).map(w=>({
      index:w.from-start.from,segment:before.text.slice(w.from,w.to)
    }));
    const unresolved=()=>only ? restoreEdit(before,after,original,i,units,segmenter) : before;
    if (cursor>=after.words.length) return unresolved();
    // The improved version may have inserted another word immediately
    // before/after the edited expression. Never absorb it into an exact match.
    let index=nearest(start,cursor,original,units.map(u=>u.segment.toLowerCase()));
    let count=units.length;
    const heard=nearest(start,cursor,original,start.corrected);
    const distance=k=>Math.abs(start.start-after.words[k].start);
    // If both forms occur next to each other, prefer the one at the
    // corrected timestamp. The ordinal disambiguates tied emissions.
    if (heard>=0 && (index<0 || distance(heard)<distance(index) ||
        (distance(heard)===distance(index) && Math.abs(heard-original)<Math.abs(index-original)))) {
      index=heard;
      count=start.corrected.length;
    }
    if (index<0) {
      const prev=before.words[original-1], next=before.words[i+1];
      const label=w=>[before.text.slice(w.from,w.to).toLowerCase()];
      const left=prev ? nearest(prev,cursor,original-1,label(prev)) : -1;
      index=left<0 ? nearest(start,cursor,original) : left+1;
      if (!after.words[index] || Math.abs(after.words[index].start-start.start)>.32) return unresolved();
      let stop=after.words.length;
      if (next) {
        stop=nearest(next,index,i+1,label(next));
        if (stop<0) stop=nearest(next,index+1,i+1);
      }
      if (stop<=index || after.words[stop-1].start>last.end+.32) return unresolved();
      count=stop-index;
    }
    edits.push({index,count,value,manual:start.corrected,units,replacement:start.replacement?.from});
    cursor=index+count;
  }
  return rewrite(after,edits,segmenter);
}

export function applyDictionary(part,plan,segmenter) {
  if (!plan?.rules.size) return part;
  const {text,words}=part;
  const edits=[];
  for (let i=0;i<words.length;i++) {
    const first=words[i];
    const options=plan.rules.get(spellingKey(text.slice(first.from,first.to),plan.lang));
    if (!options) continue;
    for (const rule of options) {
      const last=words[i+rule.count-1];
      if (!last) continue;
      const found=text.slice(first.from,last.to);
      if (spellingKey(found,plan.lang)!==rule.key) continue;
      if (found!==rule.text) {
        if (rule.action==='suggest') {
          edits.push({index:i,count:1,suggestion:{text:rule.text,count:rule.count}});
        } else {
          edits.push({index:i,count:rule.count,value:rule.text,spelling:rule.action==='case',
            replacement:rule.action==='replace'?found:undefined});
        }
      }
      i+=rule.count-1;
      break;
    }
  }
  return edits.length ? rewrite(part,edits,segmenter) : part;
}
