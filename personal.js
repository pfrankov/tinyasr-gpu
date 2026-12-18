import { dictionaryPlan, spellingKey } from './dictionary.js';
import { locale } from './languages.js';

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
  return {get,save,learn};
}
