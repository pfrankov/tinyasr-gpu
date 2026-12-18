import {test} from 'node:test';
import assert from 'node:assert/strict';
import {personalDictionary} from '../web/personal.js';

function storage() {
  const data=new Map();
  return {getItem:k=>data.get(k)??null, setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k),data};
}
test('a fresh session shares spellings, scopes corrections to the audio language and can forget them',()=>{
  const db=storage();
  const d=personalDictionary(db);
  d.save('ru',['GitHub | гитхаб','C++ | си плюс плюс'],[]);
  d.learn('ru','новицкай','Новицкий');
  const next=personalDictionary(db);
  assert.deepEqual(next.get('en'),{dictionary:['GitHub | гитхаб','C++ | си плюс плюс'],replacements:[]});
  assert.deepEqual(next.get('ru').replacements,[{from:'новицкай',to:'Новицкий'}]);
  next.learn('ru','Новицкай','Новицкая');
  assert.equal(next.get('ru').replacements.length,1);
  next.learn('en','Knuth','Donald Knuth');
  next.save('ru',[],[]);
  assert.deepEqual(d.get('ru'),{dictionary:[],replacements:[]});
  assert.equal(d.get('en').replacements[0].to,'Donald Knuth');
  d.save('en',[],[]);
  assert.equal(db.data.size,0);
});
test('rejected changes never replace the saved list',()=>{
  const db=storage(),d=personalDictionary(db);
  d.save('en',['Apple'],[]);
  assert.throws(()=>d.save('en',['foo | '],[]));
  db.setItem=()=>{throw Error('Quota')};
  assert.throws(()=>d.learn('en','foo','bar'));
  assert.deepEqual(d.get('en'),{dictionary:['Apple'],replacements:[]});
});
test('a shared dictionary cannot become conflicting when the recording language changes',()=>{
  const db=personalDictionary(storage());
  db.save('tr',['İstanbul'],[]);
  assert.throws(()=>db.save('tr',['I','i'],[]),/Conflicting/);
  assert.throws(()=>db.save('en',['İ','i'],[]),/Conflicting/);
  assert.deepEqual(db.get('en').dictionary,['İstanbul']);
});
test('automatic words are language-local, bounded and independent of manual entries',()=>{
  const db=storage(), personal=personalDictionary(db);
  personal.save('ru',['GitHub'],[{from:'ада',to:'Ада'}]);
  const manual=db.getItem('tinyasr.dictionary');
  personal.observe('ru',['Азарова','Азарова','АЗАРОВА','foo@example.com','12345678','a whole sentence']);
  assert.deepEqual(personal.history('en'),{enabled:true,words:[],strong:[]});
  assert.deepEqual(personalDictionary(db).history('ru'),{enabled:true,words:['Азарова'],strong:[]});
  assert.equal(db.getItem('tinyasr.dictionary'),manual);
  personal.observe('en',['Petersburg']);
  const many=Array.from({length:140},(_,i)=>'Марина'+String.fromCharCode(1072+i%30,1072+Math.floor(i/30)));
  personal.observe('ru',many);
  assert.equal(personal.history('ru').words.length,96);
  personal.setHistory('ru',{enabled:false,words:[]});
  personal.observe('ru',['Азарова']);
  assert.deepEqual(personal.history('ru'),{enabled:false,words:[],strong:[]});
  assert.deepEqual(personal.history('en'),{enabled:true,words:['Petersburg'],strong:[]});
  assert.equal(db.getItem('tinyasr.dictionary'),manual);
  personal.setHistory('en',{enabled:true,words:[]});
  personal.setHistory('ru',{enabled:true,words:[]});
  assert.deepEqual([...db.data.keys()],['tinyasr.dictionary']);
});

test('repeat decoding cannot promote a spelling and forgotten terms leave no confidence data',()=>{
  const db=personalDictionary(storage());
  for (let i=0;i<5;i++) db.observe('en',['Petersburg']);
  assert.deepEqual(db.history('en').strong,[]);
  db.observe('en',['Petersburg','Hoffman'],['Petersburg','Other']);
  assert.deepEqual(db.history('en').strong,['Petersburg']);
  db.observe('en',['Hoffman']);
  assert.deepEqual(db.history('en').strong,['Petersburg']);
  db.setHistory('en',{...db.history('en'),words:['Hoffman']});
  assert.deepEqual(db.history('en'),{enabled:true,words:['Hoffman'],strong:[]});
  db.observe('en',['Petersburg']);
  assert.deepEqual(db.history('en').strong,[]);
});

test('separate recordings establish a word without saving their names, audio, time or full sizes',()=>{
  const db=storage(),personal=personalDictionary(db);
  const fromFile=size=>personal.observe('ru',['Калининград'],[],size);
  for(let i=0;i<6;i++) fromFile(11387233);
  assert.deepEqual(personal.history('ru').strong,[]);
  fromFile(9565772);
  assert.deepEqual(personalDictionary(db).history('ru').strong,[]);
  fromFile(17304485);
  assert.deepEqual(personal.history('ru').strong,['Калининград']);
  assert.doesNotMatch(db.getItem('tinyasr.observed.ru'),/11387233|9565772|17304485/);
  personal.setHistory('ru',{enabled:true,words:[]});
  fromFile(11387233);
  assert.deepEqual(personal.history('ru').strong,[]);
});

test('a damaged automatic list never locks the personal dictionary',()=>{
  const db=storage(),personal=personalDictionary(db);
  personal.learn('ru','Акме','ACME');
  db.setItem('tinyasr.observed.ru','{');
  assert.deepEqual(personal.history('ru').words,[]);
  assert.equal(personal.get('ru').replacements[0].to,'ACME');
  personal.observe('ru',['Михаил']);
  assert.deepEqual(personal.history('ru').words,['Михаил']);
});
