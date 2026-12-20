import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recognitionOptions } from '../scripts/recognition-options.mjs';

test('an acoustic benchmark rejects a supplied dictionary before reading it',async()=>{
  await assert.rejects(recognitionOptions('ru',{DICTIONARY:'unused.txt'},true),/DICTIONARY/);
  assert.deepEqual(await recognitionOptions('ru',{BEAM:'4'},true),{
    beam:4,wordScores:false,acousticOnly:true
  });
});

test('benchmark requests share decoder defaults and validate local spellings before opening a browser',async()=>{
  assert.deepEqual(await recognitionOptions('en',{}),{beam:1,dictionary:[],wordScores:false});
  assert.deepEqual(await recognitionOptions('en',{BEAM:'5'}),{beam:5,dictionary:[],wordScores:false});
  await assert.rejects(recognitionOptions('en',{BEAM:'2'}),/BEAM/);
  await assert.rejects(recognitionOptions('en',{WORD_SCORES:'true'}),/WORD_SCORES/);
  const temp=await mkdtemp(join(tmpdir(),'tinyasr-test-'));
  try {
    const file=join(temp,'terms.txt');
    const flags={DICTIONARY:file,BEAM:'4',WORD_SCORES:'1'};
    await writeFile(file,' WebGPU | веб джи пи ю \r\n\nМарина Лосева\n');
    assert.deepEqual(await recognitionOptions('ru',flags),{
      beam:4,dictionary:['WebGPU | веб джи пи ю','Марина Лосева'],wordScores:true});
    await writeFile(file,'Example | ');
    await assert.rejects(recognitionOptions('en',flags),/Invalid dictionary/);
  } finally { await rm(temp,{recursive:true,force:true}); }
});
