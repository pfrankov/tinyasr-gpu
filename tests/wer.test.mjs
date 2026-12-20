import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {examples} from '../web/examples.js';
import {wordErrors, normalizeWords} from '../web/wer.js';

// Slow row-by-row edit distance, independent of the implementation in the demo.
function scalar(a,b) {
  let prev=Array.from({length:b.length+1},(_,i)=>i);
  for (const x of a) {
    const next=[prev[0]+1];
    for (const [j,y] of b.entries())
      next.push(Math.min(prev[j]+Number(x!==y),next[j]+1,prev[j+1]+1));
    prev=next;
  }
  return prev[b.length];
}

test('demo normalization matches the corpus scorer and counts every edit',()=>{
  assert.deepEqual(normalizeWords('Ёж… Е\u0308Ж! １２_3, To-day’s café.'),['еж','еж','12','3','to','day','s','café']);
  assert.equal(wordErrors(['once'],['twice','and','again']),3);
  assert.equal(wordErrors(['a','b','c'],[]),3);
  assert.equal(wordErrors(['the','red','door'],['the','door']),1);
});

test('word distance agrees with scalar DP across word and bit boundaries',()=>{
  let state=123;
  const sample=n=>Array.from({length:n},()=>String((state=Math.imul(1664525,state)+1013904223>>>0)%7));
  for (const n of [0,1,2,15,31,32,33,63,64,65,129,256,347]) {
    const a=sample(n);
    for (const b of [a,sample(n),sample(15),sample(n+43),['one',...a,'two']]) {
      const expected=scalar(a,b);
      assert.equal(wordErrors(a,b),expected);
      assert.equal(wordErrors(b,a),expected);
    }
  }
});

for (const [language,{file,reference,referenceBytes,referenceHash}] of Object.entries(examples)) {
  test(language+' demo has a separate word reference tied to the exact audio',async()=>{
    const clip=await readFile('web/'+file);
    const data=await readFile('web/'+reference);
    assert.equal(data.length,referenceBytes);
    assert.equal(createHash('sha256').update(data).digest('hex'),referenceHash);
    const {audio,vocabulary,words}=JSON.parse(data);
    assert.equal(audio,createHash('sha256').update(clip).digest('hex'));
    assert.equal(words.length,language==='ru'?7603:9315);
    assert.deepEqual(normalizeWords(vocabulary.join(' ')),vocabulary);
    assert.equal(new Set(vocabulary).size,vocabulary.length);
    assert.ok(words.every(id=>Number.isInteger(id) && vocabulary[id]));
    const referenceWords=words.map(id=>vocabulary[id]);
    assert.equal(wordErrors(referenceWords,referenceWords),0);
    assert.equal(wordErrors(referenceWords,referenceWords.slice(1)),1);
    assert.equal(referenceWords[0],language==='ru'?'отчего':'it');
    assert.equal(referenceWords.at(-1),language==='ru'?'лизы':'night');
  });
}
