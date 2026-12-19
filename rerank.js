import {mixedAlphabet,spellingDistance,spellingKey,withoutMarks} from './dictionary.js';
import {wordUnits} from './timing.js';

export function takeCandidates(source) {
  return source.take_candidates().map(c=>{
    const {text,frames,margins,gap}=c;
    c.free();
    return {text,frames,margins,gap};
  });
}

// A Bloom filter of attested words. A hit is evidence, never a spelling
// instruction. The six bit probes must match the offline builder.
export function attested(bits,word) {
  if (!bits) return false;
  let h=2166136261;
  for (const c of word) h=Math.imul(h^c.codePointAt(0),16777619);
  h=Math.imul(h^(h>>>16),0x7feb352d);
  h=Math.imul(h^(h>>>15),0x846ca68b);
  h=(h^(h>>>16))>>>0;
  const step=(h>>>16)|1;
  for (let i=0;i<6;i++) {
    const bit=((h+i*step)>>>0)%(bits.length*8);
    if (!(bits[bit>>>3] & (1<<(bit&7)))) return false;
  }
  return true;
}

function remember(store,key,value,limit) {
  store.delete(key);
  store.set(key,value);
  if (store.size>limit) store.delete(store.keys().next().value);
}

// One instance per recording. Consume windows in audio order even when
// recognition runs in parallel. Only original acoustic evidence is learned.
export function createRanker(segmenter,spelling,bits,{dictionary=true,context=true,model=true}={}) {
  const lang=segmenter.resolvedOptions().locale;
  const key=s=>spellingKey(s,lang);
  const tokens=part=>part.words.map(w=>key(part.text.slice(w.from,w.to)));
  const manual=new Set(),prefixes=new Set();
  if (spelling) for (const rules of spelling.rules.values()) for (const rule of rules) {
    for (const s of [rule.key,rule.text]) for (const u of wordUnits(s,segmenter)) {
      const t=key(u.segment);
      manual.add(t);
      if (t.length>=5) prefixes.add(t.slice(0,4));
    }
  }
  const reserved=w=>manual.has(w) || (w.length>=5 && prefixes.has(w.slice(0,4)));
  const terms=new Map(),pairs=new Map();
  let index=0;
  const pair=(a,b)=>a+' '+b;
  const recent=(a,b)=>a!==undefined && b!==undefined && index-pairs.get(pair(a,b))<=8;
  function support(z,i) {
    const w=z[i];
    return context && (recent(z[i-1],w) || recent(w,z[i+1]));
  }
  function observe(main,z,changed) {
    let last;
    for (let i=0;i<z.length;i++) {
      const t=z[i],w=main.words[i];
      if (i===changed || !t || t.length>64 || w.corrected || w.replacement || w.reviewed ||
          !(w.margin>=3) || !/^\p{L}[\p{L}\p{M}]*$/u.test(t)) {
        last=undefined;
        continue;
      }
      if (dictionary && t.length>=5 && w.margin>=5) remember(terms,t,Math.min(2,(terms.get(t)??0)+1),1024);
      if (context && last && w.start-main.words[i-1].end<=.6)
        remember(pairs,pair(last,t),index,512);
      last=t;
    }
  }
  return (main,rivals=[])=>{
    index++;
    const x=tokens(main);
    let winner=main,best=.2,changed=-1;
    for (const candidate of rivals) {
      if (candidate.words.length!==x.length || !(candidate.gap>=0 && candidate.gap<5)) continue;
      const y=tokens(candidate);
      let i=0;
      while (i<x.length && x[i]===y[i]) i++;
      if (i===x.length || y.some((s,j)=>j>i && s!==x[j])) continue;
      const a=x[i], b=y[i];
      if (reserved(a) || reserved(b) || a.length>64 || b.length>64 || mixedAlphabet(a+b) ||
          withoutMarks(a)===withoutMarks(b) ||
          !/^\p{L}[\p{L}\p{M}]{2,}$/u.test(a) || !/^\p{L}[\p{L}\p{M}]{2,}$/u.test(b)) continue;
      const near=support(y,i)-support(x,i);
      const lexical=model ? attested(bits,b)-attested(bits,a) : 0;
      if (terms.has(a) && near<=0) continue;
      const named=i>0 && /\p{Lu}/u.test(candidate.text[candidate.words[i].from]) &&
        !/\p{Sentence_Terminal}/u.test(candidate.text.slice(candidate.words[i-1].to,candidate.words[i].from));
      const strong=terms.get(b)===2 || named;
      const known=terms.has(b) && (strong || near>0) && !terms.has(a);
      // Pairwise log odds for the competing reading. Preserve the primary
      // when neither context nor the local language model favours a change.
      if (!known && near<=0 && lexical<=0) continue;
      // Repetition on its own is weak evidence for a different word.
      if (lexical<=0 && spellingDistance(a,b)>2) continue;
      const margin=Math.min(6,candidate.words[i].margin)-Math.min(6,main.words[i].margin);
      // The four fitted coefficients come from scripts/train-ranker.py.
      // The separate, bounded bonuses use this recording alone.
      const logOdds=.0576-.4358*candidate.gap+1.5907*lexical+.0759*margin;
      const score=logOdds+.85*known+1.1*near;
      if (score>best) {
        winner=candidate;
        best=score;
        changed=i;
      }
    }
    observe(main,x,changed);
    return winner;
  };
}
