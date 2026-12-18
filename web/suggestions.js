import { spellingKey } from './dictionary.js';
import { locale } from './languages.js';
import { REVIEW_MARGIN, wordUnits } from './timing.js';

// Keep spelling evidence separate from decoder weights and explicit rules.
// The list contains only individual labels, never their audio or context.
export const MAX_SAVED_WORDS = 96;
const MAX_TRACKED = 8192;
const confident = 4;
const corroborating = 3;
const capitals = /[\p{Lu}\p{Lt}]/u;
const uncased = /^[^\p{Lu}\p{Ll}\p{Lt}]+$/u;
const technical = /.[\p{Lu}\p{Lt}]|[+#&]/u;
const labelPattern = /^\.?\p{L}[\p{L}\p{M}]*(?:[’'&\u200c\u200d]\p{L}[\p{L}\p{M}]*)*(?:\+\+|#)?$/u;

export function isLabel(s) {
  if (typeof s !== 'string' || s.length<2 || s.length>40 || !labelPattern.test(s)) return false;
  if (/\p{Script=Latin}/u.test(s) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(s)) return false;
  return s.length>=5 || technical.test(s) || (s.length>=3 && uncased.test(s));
}

function address(text,word) {
  // Word segmentation can split a URL or an email into ordinary-looking
  // words. Exclude identifier components on either side of the separator.
  const left = text.slice(Math.max(0,word.from-64),word.from);
  const right = text.slice(word.to,word.to+64);
  return /[@:/\\=_\d]\S*$/u.test(left) || /^\S*[@/\\=_\d]/u.test(right) ||
    /^\.[\p{L}\d]/u.test(right);
}

// Require the changed letters to overlap the weakest acoustic decision.
// The same stem with a different ending is often a valid inflection.
function similar(a,b,weak) {
  if (a===b || Math.abs(a.length-b.length)>1) return false;
  let start=0, end=0;
  const n=Math.min(a.length,b.length);
  while (start<n && a[start]===b[start]) start++;
  while (end<n-start && a[a.length-end-1]===b[b.length-end-1]) end++;
  if (end<2 && !uncased.test(a)) return false;
  const x=a.slice(start,a.length-end), y=b.slice(start,b.length-end);
  if ((x.length>1 || y.length>1) && !(x.length===2 && y.length===2 && x[0]===y[1] && x[1]===y[0])) return false;
  if (x.length===0) return weak[0]<=start && start<=weak[1];
  return start<weak[1] && weak[0]<start+x.length;
}

function manualTerms(lang,dictionary,replacements) {
  const protectedKeys=new Set(), preferred=new Map();
  if (!dictionary.length && !replacements.length) return {protectedKeys,preferred};
  const segmenter=new Intl.Segmenter(lang,{granularity:'word'});
  function add(value,offer) {
    for (const {segment} of wordUnits(value,segmenter)) protectedKeys.add(spellingKey(segment,lang));
    if (offer && isLabel(value)) preferred.set(spellingKey(value,lang),value);
  }
  for (const line of dictionary) {
    for (const [i,form] of line.split('|').entries()) add(form.trim(),i===0);
  }
  for (const {from,to} of replacements) {
    add(from,false);
    add(to,true);
  }
  return {protectedKeys,preferred};
}

// A name with another initial can be a different person. Even for a known
// spelling, require a close decision on a small part of a distinctive word.
function automatic({word,spelling,part,index},best,seen,key) {
  if (!best.strong || word.margin>.5 || spelling[0]!==best.spelling[0]) return false;
  const width=word.weak[1]-word.weak[0];
  if (width>3 || width*2>spelling.length) return false;
  // A mark or sign can distinguish names or change gender, even when the
  // underlying base letters are identical.
  const signs=s=>s.normalize('NFD').replace(/[^\p{M}ьъ]/gu,'');
  if (signs(spelling)!==signs(best.spelling)) return false;
  const length=Math.min(spelling.length,best.spelling.length);
  if (technical.test(best.text)) return length>=5;
  if (uncased.test(spelling)) return length>=5 && spelling.at(-1)===best.spelling.at(-1);
  if (capitals.test(best.text[0])) return length>=8;
  if (length<9 || spelling.slice(0,3)!==best.spelling.slice(0,3) ||
      spelling.slice(-3)!==best.spelling.slice(-3)) return false;
  // For two ordinary words a single letter can completely change the
  // meaning. Require the same neighbours in this recording, on both sides.
  const neighbour=(p,i)=>{
    const w=p.words[i];
    return w && key(p.text.slice(w.from,w.to));
  };
  const left=neighbour(part,index-1), right=neighbour(part,index+1);
  return left && right && seen.get(best.spelling)?.contexts?.some(([p,i])=>
    neighbour(p,i-1)===left && neighbour(p,i+1)===right);
}

const established = item => item && (item.mentions>=3 || (item.priority!==2 && item.clear>=2));

// Score the original cues together, including later evidence. Nothing
// produced by this pass is fed back into the observations.
export function suggestWords(parts,{language,dictionary=[],replacements=[],knownWords=[],strong=[]}) {
  const lang=locale(language);
  const key=s=>spellingKey(s,lang);
  const {protectedKeys,preferred}=manualTerms(lang,dictionary,replacements);
  const seen=new Map(), uncertain=[];
  for (const part of parts) {
    const {text,words}=part;
    for (let i=0;i<words.length;i++) {
      const w=words[i];
      if (w.reviewed || w.corrected || w.replacement || w.suggestion || !Number.isFinite(w.margin)) continue;
      const label=text.slice(w.from,w.to);
      if (!isLabel(label) || address(text,w)) continue;
      const spelling=key(label);
      if (w.margin<=REVIEW_MARGIN) {
        if (!protectedKeys.has(spelling) && w.weak && spelling.length===label.length) {
          uncertain.push({word:w,spelling,part,index:i});
        }
        continue;
      }
      if (protectedKeys.has(spelling) && !preferred.has(spelling)) continue;
      let item=seen.get(spelling);
      if (!item) {
        if (seen.size>=MAX_TRACKED) continue;
        item={spelling,label,count:0,best:-1,priority:0,mentions:0,clear:0,last:-Infinity};
        seen.set(spelling,item);
      }
      // Count independent occurrences within this pass, never replays of
      // the same cue. Weaker hits still disqualify an alternative spelling.
      if (w.margin>=corroborating && w.start>=item.last+1) {
        item.mentions++;
        if (w.margin>=6) item.clear++;
        item.last=w.start;
      }
      if (w.margin<confident) continue;
      const gap=text.slice(words[i-1]?.to??0,w.from);
      const inSentence=i>0 && !/[.!?…।。！？]/u.test(gap);
      const priority=technical.test(label) ? 3 :
        capitals.test(label[0]) && (inSentence || words.length===1) ? 2 : 0;
      if (priority>item.priority || (priority===item.priority && w.margin>item.best)) {
        item.label=label;
        item.best=w.margin;
        item.start=w.start;
        item.end=w.end;
        item.priority=priority;
      }
      item.count++;
      if (!priority && label.length>=10 && item.count<=4) (item.contexts??=[]).push([part,i]);
    }
  }
  // Without a distinctive spelling, require repetition. Short ordinary
  // words produce mostly grammatical variants in inflected languages.
  const reliable=[...seen.values()].filter(x=>!protectedKeys.has(x.spelling) && (x.priority ||
    (x.count>=2 && (uncased.test(x.label) || x.label.length>=10))));
  reliable.sort((a,b)=>b.priority-a.priority || b.mentions-a.mentions || b.best-a.best);
  const top=reliable.slice(0,MAX_SAVED_WORDS);
  const learned=top.map(x=>x.label);
  const suggestions=new Map();
  const result={suggestions,learned,strong:top.filter(established).map(x=>x.label)};
  if (!uncertain.length) return result;

  // Index only plausible endings. Cap the fan-out instead of comparing
  // every weak word with the full vocabulary of a long recording.
  const byEnd=new Map(), registered=new Map();
  const trusted=new Set(strong.slice(0,MAX_SAVED_WORDS));
  function offer(text,source,start,repeated=false) {
    const spelling=key(text);
    if (registered.has(spelling) || (source!=='dictionary' && protectedKeys.has(spelling))) return;
    const candidate={text,spelling,source,start,strong:repeated || trusted.has(text)};
    registered.set(spelling,candidate);
    const group=uncased.test(spelling)?spelling.length:spelling.slice(-2);
    if (!byEnd.has(group)) byEnd.set(group,[]);
    byEnd.get(group).push(candidate);
  }
  for (const [spelling,term] of preferred) {
    offer(term,'dictionary',undefined,established(seen.get(spelling)) || (technical.test(term) && term.length>=7));
  }
  for (const item of reliable.slice(0,512)) offer(item.label,'recording',item.start,established(item));
  for (const term of knownWords.slice(0,MAX_SAVED_WORDS)) if (isLabel(term)) offer(term,'history');
  for (const target of uncertain) {
    const {word,spelling}=target;
    const exact=registered.get(spelling);
    if (exact) {
      // Restore a distinctive brand such as GitHub. A regular capital at
      // the start of a sentence or an acronym like IT proves no such case.
      const heard=target.part.text.slice(word.from,word.to);
      if (exact.strong && /\p{Ll}\p{Lu}/u.test(exact.text) && heard!==exact.text &&
          heard.toLowerCase()===exact.text.toLowerCase()) {
        suggestions.set(word,{text:exact.text,source:exact.source,automatic:true});
      }
      continue;
    }
    if (seen.has(spelling)) continue;
    const groups=uncased.test(spelling) ? [spelling.length-1,spelling.length,spelling.length+1] : [spelling.slice(-2)];
    let best, ambiguous=false, competing=false;
    for (const group of groups) {
      const options=byEnd.get(group);
      if (!options) continue;
      if (options.length>64) { ambiguous=true; break; }
      for (const candidate of options) {
        if (!similar(spelling,candidate.spelling,word.weak)) continue;
        if (best) {
          competing=true;
          if (best.source==='dictionary' && candidate.source!=='dictionary') continue;
          if (candidate.source==='dictionary' && best.source!=='dictionary') { best=candidate; continue; }
          ambiguous=true;
          break;
        }
        best=candidate;
      }
    }
    if (best && !ambiguous) {
      const {text,source,start}=best;
      if (source!=='dictionary' && !best.strong && text.length<6 && !technical.test(text) && !uncased.test(text)) continue;
      const hint={text,source};
      if (start!==undefined) {
        hint.start=start;
        hint.end=seen.get(best.spelling).end;
      }
      if (!competing && automatic(target,best,seen,key)) hint.automatic=true;
      suggestions.set(word,hint);
    }
  }
  return result;
}
