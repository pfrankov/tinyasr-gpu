// Replay frozen beam outputs. The ranker never sees reference text.
import assert from 'node:assert/strict';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createRanker} from '../web/rerank.js';
import {locale} from '../web/languages.js';
import {applyDictionary,dictionaryPlan} from '../web/dictionary.js';
import {selectRefinedSegments} from '../web/timing.js';
import {rankModelFor} from '../web/rank-models.js';
import {fixture} from '../tests/pinned.mjs';
import {recognitionOptions} from './recognition-options.mjs';

const [path,language,out]=process.argv.slice(2);
if (!path || !language || !out) throw Error('Usage: node scripts/benchmark-ranking.mjs PATHS.jsonl LANGUAGE OUT_DIR');
const data=(await readFile(path,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
const {dictionary}=await recognitionOptions(language);
const plan=dictionaryPlan(language,dictionary);
const segmenter=new Intl.Segmenter(locale(language),{granularity:'word'});
const file=rankModelFor(language);
const bits=file && (await fixture(file)).subarray(512);
await mkdir(out,{recursive:true});
for (const [mode,dictionary,context,model] of [
  ['base',false,false,false],
  ['dictionary',true,false,false],
  ['context',false,true,false],
  ['memory',true,true,false],
  ['model',false,false,true],
  ['all',true,true,true]
]) {
  let changes=0,windows=0;
  const rows=data.map(row=>{
    const rank=createRanker(segmenter,plan,bits,{dictionary,context,model});
    const chosen=row.windows.map(w=>applyDictionary(mode==='base'?w.main:rank(w.main,w.rivals),plan,segmenter));
    const selected=selectRefinedSegments(row.windows.map(w=>w.first),chosen);
    const text=selected.map(s=>s.text).filter(Boolean).join(' ');
    if (mode==='base') assert.equal(text,row.text);
    for (const [i,part] of selected.entries()) {
      const w=row.windows[i];
      const original=w.kept?w.first:applyDictionary(w.main,plan,segmenter);
      if (part.text!==original.text) changes++;
    }
    windows+=selected.length;
    return JSON.stringify({file:row.file,text});
  });
  await writeFile(join(out,mode+'.jsonl'),rows.join('\n')+'\n');
  console.log(JSON.stringify({mode,files:data.length,windows,changes}));
}
