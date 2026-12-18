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
