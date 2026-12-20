import { readFile,stat } from 'node:fs/promises';
import { dictionaryPlan } from '../web/dictionary.js';

// Identical request flags for SDK and low-level corpus benchmarks. Never
// include the file name or the personal terms in performance summaries.
export async function recognitionOptions(language,env=process.env,acousticOnly=false) {
  const {BEAM='1',WORD_SCORES='0',DICTIONARY}=env;
  if (!['1','4','5'].includes(BEAM)) throw RangeError('Expected BEAM=1, BEAM=4 or BEAM=5');
  if (!['0','1'].includes(WORD_SCORES)) throw RangeError('Expected WORD_SCORES=0 or WORD_SCORES=1');
  if (acousticOnly) {
    if (DICTIONARY) throw Error('Unset DICTIONARY to measure recognition without word hints');
    return {beam:Number(BEAM),wordScores:WORD_SCORES==='1',acousticOnly:true};
  }
  let dictionary=[];
  if (DICTIONARY) {
    const file=await stat(DICTIONARY);
    if (!file.isFile() || file.size>65536) throw RangeError('Expected a dictionary file up to 64 KiB');
    dictionary=(await readFile(DICTIONARY,'utf8')).split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    dictionaryPlan(language,dictionary);
  }
  return {beam:Number(BEAM),wordScores:WORD_SCORES==='1',dictionary};
}
