import { dictionaryPlan, spellingKey } from './dictionary.js';
import { locale } from './languages.js';
import { isLabel, MAX_SAVED_WORDS } from './suggestions.js';

// Keep manual entries together and each remembered replacement tied to the
// recording language, even when several languages share a checkpoint.
const key='tinyasr.dictionary';
export function personalDictionary(storage) {
  function read() {
    const raw=storage.getItem(key);
    if (raw===null) return {dictionary:[],learned:{}};
    const entry=JSON.parse(raw);
    if (!Array.isArray(entry?.dictionary) || !entry.learned || typeof entry.learned!=='object' ||
        Array.isArray(entry.learned)) throw Error('Invalid saved dictionary');
    return entry;
  }
  function get(language) {
    const {dictionary,learned}=read();
    return {dictionary,replacements:learned[language]??[]};
  }
  function save(language,dictionary,replacements) {
    const {learned}=read();
    if (replacements.length) learned[language]=replacements;
    else delete learned[language];
    // Changing shared hints must not break another language's next recording.
    // Standard, Turkic and Lithuanian casing have different collisions.
    for (const code of new Set([language,'en','tr','lt',...Object.keys(learned)])) {
      dictionaryPlan(code,dictionary,learned[code]);
    }
    if (!dictionary.length && !Object.keys(learned).length) storage.removeItem(key);
    else storage.setItem(key,JSON.stringify({dictionary,learned}));
  }
  function learn(language,from,to) {
    const {dictionary,replacements}=get(language);
    const lang=locale(language);
    const source=spellingKey(from,lang);
    const rules=replacements.filter(x=>spellingKey(x.from,lang)!==source);
    if (from!==to) rules.push({from,to});
    save(language,dictionary,rules);
  }
  // Separate keys keep a background vocabulary update from racing a
  // dictionary edit or rewriting information about any other language.
  const historyKey=language=>'tinyasr.observed.'+language;
  function unique(language,words) {
    const lang=locale(language), labels=new Map();
    for (const word of words) {
      if (!isLabel(word)) continue;
      const k=spellingKey(word,lang);
      if (!labels.has(k)) labels.set(k,word);
      if (labels.size===MAX_SAVED_WORDS) break;
    }
    return [...labels.values()];
  }
  function observations(language) {
    const raw=storage.getItem(historyKey(language));
    const entries=new Map();
    if (raw===null) return {enabled:true,entries};
    let saved;
    try { saved=JSON.parse(raw); }
    catch { return {enabled:true,entries}; }
    if (Array.isArray(saved?.entries)) {
      for (const pair of saved.entries.slice(0,MAX_SAVED_WORDS)) {
        if (!Array.isArray(pair) || !isLabel(pair[0]) || !Number.isInteger(pair[1])) continue;
        entries.set(pair[0],pair[1]);
      }
    }
    return {enabled:saved?.enabled!==false,entries};
  }
  function history(language) {
    const {enabled,entries}=observations(language);
    const words=[...entries.keys()];
    return {enabled,words,strong:words.filter(w=>entries.get(w)===-1)};
  }
  function write(language,enabled,entries) {
    const name=historyKey(language);
    if (enabled && !entries.length) return storage.removeItem(name);
    const json=JSON.stringify({enabled,entries});
    if (storage.getItem(name)!==json) storage.setItem(name,json);
  }
  function setHistory(language,{enabled,words}) {
    const {entries}=observations(language);
    write(language,enabled,unique(language,words).map(w=>[w,entries.get(w)??0]));
  }
  function observe(language,words,strong=[],bytes=0) {
    if (!words.length) return;
    const {enabled,entries}=observations(language);
    if (!enabled) return;
    // At most one bit per file-size bucket. Reopening the same audio never
    // adds a vote. Collisions can only delay promotion. After three distinct
    // buckets or strong in-file evidence, discard the bits and keep a flag.
    const bit=bytes?1<<(Math.imul(bytes,0x9e3779b1)>>>27):0;
    const heard=new Set(words), trusted=new Set(strong);
    const next=unique(language,[...words,...entries.keys()]).map(w=>{
      const mask=(entries.get(w)??0) | (heard.has(w)?bit:0);
      const rest=mask & (mask-1);
      return [w,(rest & (rest-1)) || trusted.has(w) ? -1 : mask];
    });
    write(language,true,next);
  }
  return {get,save,learn,history,setHistory,observe};
}
