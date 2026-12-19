import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dictionaryPlan} from '../web/dictionary.js';
import {wordUnits} from '../web/timing.js';
import {attested,createRanker} from '../web/rerank.js';
import {rankModelFor} from '../web/rank-models.js';

const segmenter=new Intl.Segmenter('ru',{granularity:'word'});
function part(text,margin=5,gap=0) {
  const words=Array.from(wordUnits(text,segmenter),({index,segment},i)=>({
    start:i*.4,end:i*.4+.35,from:index,to:index+segment.length,margin
  }));
  return {text,words,gap};
}
const start=(terms=[])=>createRanker(segmenter,dictionaryPlan('ru',terms));

test('frequency tables are pinned, language-specific and under 1 MB',async()=>{
  for (const code of ['de','en','fr','ru','uk']) {
    const model=rankModelFor(code);
    const bytes=await readFile(new URL('../ranking/'+code+'.bin',import.meta.url));
    assert.ok(model.size<=1_000_000);
    assert.equal(model.size,bytes.length);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),model.sha256);
    assert.match(bytes.subarray(0,512).toString(),/CC BY-SA/);
    assert.ok(model.url.endsWith('/ranking/'+code+'.bin'));
  }
  assert.equal(rankModelFor('RU'),rankModelFor('ru'));
  assert.equal(rankModelFor('am'),undefined);
  const bits=(await readFile(new URL('../ranking/ru.bin',import.meta.url))).subarray(512);
  assert.equal(attested(bits,'памела'),true);
  assert.equal(attested(bits,'памело'),false);
  const rank=createRanker(segmenter,null,bits);
  const main=part('Профессор Памело Фергюсон.',0);
  const other=part('Профессор Памела Фергюсон.',0,.7);
  assert.equal(rank(main,[other]),other);
  assert.equal(rank(main,[{...other,gap:4}]),main);
  assert.equal(rank(main,[part('Профессор Памела пришла.',0,.3)]),main);
  assert.equal(createRanker(segmenter,dictionaryPlan('ru',['Памело']),bits)(main,[other]),main);
});

test('context is causal, confined to one take and never invents a candidate',()=>{
  const rank=start();
  const main=part('Ждём Карину.',.3),other=part('Ждём Марину.',.3,.5);
  assert.equal(rank(main,[other]),main);
  rank(part('Мы пригласили Марину.'));
  assert.equal(rank(main,[other]),other);
  assert.equal(rank(main,[]),main);
  assert.equal(start()(main,[other]),main);
  assert.equal(rank(main,[{...other,gap:9}]),main);
});

test('a matching neighbouring word distinguishes two established spellings',()=>{
  const rank=start();
  rank(part('Проект Орбита уже готов.'));
  rank(part('Заказчик Орбис ждёт.'));
  const main=part('Проект Орбис.',.25),other=part('Проект Орбита.',.25,.4);
  assert.equal(rank(main,[other]),other);
  // A repeated phrase must not replace a completely different name.
  const distinct=part('Проект Зенит.',.25);
  assert.equal(rank(distinct,[other]),distinct);
});

test('word frequency alone must not displace a technical term or change alphabets',()=>{
  const rank=createRanker(segmenter,dictionaryPlan('ru',['GitLab | гитлаб']));
  rank(part('Написали в Гитлер.'));
  const main=part('Репозиторий переехал в Гитлов.',.2);
  assert.equal(rank(main,[part('Репозиторий переехал в Гитлер.',.2,.1)]),main);
  const acronym=part('Индекс NPWS.',.5);
  rank(part('Это индекс НПВС.'));
  assert.equal(rank(acronym,[part('Индекс НПВС.',.25,.3)]),acronym);
});

test('a common modal in earlier remarks cannot change a different modal',()=>{
  const rank=createRanker(new Intl.Segmenter('en',{granularity:'word'}));
  rank(part('I could try.'));
  rank(part('We could meet.'));
  const main=part('I can try.',.3);
  assert.equal(rank(main,[part('I could try.',.3,.1)]),main);
  const sentence=start();
  sentence(part('Could I see it?'));
  const request=part('Would you like it?',.1);
  assert.equal(sentence(request,[part('Could you like it?',.1,.1)]),request);
});

test('neighbouring words do not erase a distinction carried by an accent',()=>{
  const rank=start();
  rank(part('Это небо синее.'));
  rank(part('Это небо светлое.'));
  const old=part('Это нёбо.',.1);
  assert.equal(rank(old,[part('Это небо.',.1,.2)]),old);
});

test('phrase evidence expires and a selected rival never teaches itself',()=>{
  const rank=start(), a=part('Проект Сокол.',.2), b=part('Проект Собол.',6,.2);
  rank(part('Проект Собол.',3.5));
  assert.equal(rank(a,[b]),b);
  for(let i=0;i<8;i++) rank(part(''));
  assert.equal(rank(a,[b]),a);
});

test('the oldest spelling retires after 1,024 other strong words',()=>{
  const rank=start();
  rank(part('Звонили Марине.'));
  const current=part('Ответили Карине.',.25), option=part('Ответили Марине.',.25,.5);
  assert.equal(rank(current,[option]),option);
  for(let i=0;i<1024;i++) {
    const word='метка'+String.fromCharCode(1072+(i>>5),1072+(i&31));
    rank(part(word));
  }
  assert.equal(rank(current,[option]),current);
});

test('weak guesses, rewritten words, explicit spellings and silence stay protected',()=>{
  const main=part('Здесь Карина.',.1),other=part('Здесь Марина.',.1,.2);
  for (const prop of ['corrected','replacement','reviewed']) {
    const rank=start();
    const seed=part('Здесь Марина.');
    seed.words[1][prop]=true;
    rank(seed);
    assert.equal(rank(main,[other]),main);
  }
  const rank=start();
  rank(part('Здесь Марина.',.4));
  assert.equal(rank(main,[other]),main);
  const manual=start(['Карина | Корина']);
  manual(part('Здесь Марина.'));
  assert.equal(manual(main,[other]),main);
  const silence=part('');
  assert.equal(manual(silence,[other]),silence);
});
