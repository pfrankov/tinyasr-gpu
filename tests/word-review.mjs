// Real speech from the original White Nights fixture. The first two occurrences are
// weak and differ in case. A third occurrence is already correct.
import {chromium} from 'playwright';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {serve} from '../scripts/serve.mjs';
import {spec,stubAppModels,stubSearch,waitForResult} from './pinned.mjs';

const published=process.argv.includes('--public');
const {server,url}=published?{url:'https://pfrankov.github.io/tinyasr-gpu/'}:await serve(0,{prefix:'/tinyasr-gpu/'});
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  // Keep this editing test independent of preceding cuts in the hour.
  // Concatenate four verbatim spoken passages. Decode the original hour
  // separately below to cover its actual first-pass spellings as well.
  const source=await browser.newPage();
  await source.goto(url);
  const input=await source.evaluateHandle(()=>document.createElement('input'));
  await input.evaluate(el=>el.type='file');
  await input.setInputFiles('tests/fixtures/white-nights-ru.opus');
  const fixture=Buffer.from(await source.evaluate(async picker=>{
    const {default:init,AudioFile}=await import('./tinyasr.js');
    const {playbackWave,playbackPart}=await import('./soundtrack.js');
    await init();
    const raw=await picker.files[0].arrayBuffer();
    const file=await AudioFile.open({read:async(a,b)=>new Uint8Array(raw,a,b-a)},raw.byteLength,'ru');
    const excerpts=[[0,12.84],[337.28,350.62],[2254.66,2270.58],[2292.46,2305]];
    const parts=[];
    let at=0;
    try {
      while (at<2305*16000) {
        const pcm=await file.next_pcm();
        for (const [from,to] of excerpts) {
          const begin=Math.max(0,Math.round(from*16000)-at);
          const end=Math.min(pcm.length,Math.round(to*16000)-at);
          if (begin<end) parts.push(playbackPart(pcm.subarray(begin,end)));
        }
        at+=pcm.length;
      }
    } finally { file.free(); }
    const reader=new FileReader();
    return new Promise((resolve,reject)=>{
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(playbackWave(parts));
    });
  },input),'base64');
  assert.equal(fixture.length,44+5464*320);
  await source.close();
  let page;
  async function freshBrowser() {
    page=await browser.newPage({locale:'ru-RU',acceptDownloads:true});
    page.setDefaultTimeout(180000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if (r.method()!=='GET'||r.postData()||/н[её]бо/iu.test(decodeURIComponent(r.url()))) errors.push('Unexpected outgoing data');
    });
    if(!published) {
      await stubAppModels(page,spec('ru'));
      await stubSearch(page,'ru');
    }
  }
  const errors=[];
  await freshBrowser();
  const el=id=>page.locator('#'+id);
  const address=process.env.STANDALONE?pathToFileURL(resolve('target/instant-voice-to-text.html')).href:url;
  const words=()=>page.locator('#text i').filter({hasText:/^н[её]бо$/iu}).allTextContents();
  const marked=async()=>{
    const count=Number(await el('reviewCount').textContent());
    assert.equal(await page.locator('#text .uncertain').count(),count);
    return count;
  };
  const corrected=['Небо','небо','небо'];
  async function openRecording() {
    await page.goto(address);
    if(process.env.CPU)await el('backend').selectOption('cpu');
    await el('audio').setInputFiles({name:'review-passages.wav',mimeType:'audio/wav',buffer:fixture});
    await waitForResult(page);
    await el('improve').waitFor();
    assert.ok(await el('notice').isHidden(),await el('notice').innerText());
    if (process.env.CPU) assert.match(await el('engine').innerText(),/^CPU/);
    if (process.env.REQUIRE_WEBGPU) assert.equal(await el('engine').innerText(),'WebGPU');
    const count=await marked();
    console.log(await el('engine').innerText(),await words(),count,'review items');
    assert.ok(count>0 && count<=8);
  }
  await openRecording();
  assert.deepEqual(await words(),['Нёбо','нёбо','небо']);
  await el('reviewWords').click();
  assert.equal(await page.locator('#wordContext mark').textContent(),'Нёбо');
  assert.equal(await el('wordValue').inputValue(),'Небо');
  assert.equal(await el('rememberWord').count(),0);
  const choices=page.locator('#wordChoices button');
  const ready=()=>page.locator('#wordChoices[aria-busy=false]').waitFor({state:'attached',timeout:15000});
  await ready();
  const spellings=await choices.allTextContents();
  assert.equal(spellings[0],'Небо');
  assert.ok(!spellings.includes('Него'));
  assert.equal(new Set(spellings).size,spellings.length);
  await choices.first().click();
  await el('saveWord').click();
  assert.deepEqual(await words(),corrected);
  const remaining=await marked();
  assert.ok(remaining<=5);
  await page.setViewportSize({width:360,height:710});
  await el('openDictionary').click();
  assert.match(await el('learnedList').textContent(),/Небо/);
  assert.doesNotMatch(await el('learnedList').textContent(),/→/);
  assert.equal(await page.locator('#learnedList li').count(),1);
  await el('saveDictionary').click();
  await el('dictionaryDialog').waitFor({state:'hidden'});
  await page.setViewportSize({width:1280,height:820});
  await el('query').fill('светлое небо');
  assert.equal(await page.locator('#text mark.current').innerText(),'светлое небо');
  const [download]=await Promise.all([page.waitForEvent('download'),el('save').click()]);
  const txt=await readFile(await download.path(),'utf8');
  assert.match(txt,/\[00:0\d\].*Небо было.*светлое небо/);
  await page.reload();
  await el('language').selectOption('en');
  await el('openDictionary').click();
  assert.ok(await el('learned').isHidden());
  await page.keyboard.press('Escape');
  await openRecording();
  assert.deepEqual(await words(),corrected);
  assert.equal(await marked(),remaining);
  const together=page.locator('#text i').filter({hasText:'солидноружёнский'});
  // Opening a word directly must work regardless of its review marker.
  await together.dblclick();
  await el('wordValue').waitFor({timeout:3000});
  assert.equal(await page.locator('#wordContext mark').textContent(),'солидноружёнский');
  await ready();
  const variants=await choices.allTextContents();
  assert.equal(variants[0],'солидной наружности');
  assert.ok(variants.length>=2 && variants.length<=4);
  await choices.first().click();
  assert.equal(await el('wordValue').inputValue(),variants[0]);
  await el('listenSource').click();
  await page.waitForFunction(()=>{
    const time=document.querySelector('#player').currentTime;
    return time>=26 && time<42.18;
  });
  await page.keyboard.press('Escape');
  assert.equal(await together.count(),1);
  await together.dblclick();
  await el('wordValue').waitFor({timeout:3000});
  await ready();
  assert.deepEqual(await choices.allTextContents(),variants);
  await choices.first().click();
  await el('saveWord').click();
  assert.match(await el('text').textContent(),/господин солидной наружности, понимавший/);
  await el('improve').click();
  await page.locator('#improve[data-mode="undo"]').waitFor({timeout:300000});
  assert.ok(await el('notice').isHidden());
  assert.deepEqual(await words(),corrected);
  assert.match(await el('text').textContent(),/солидной наружности, понимавший/);
  assert.ok((await marked())<=8);
  // Also check the same unmodified recording on the file path. Only
  // the middle spelling needs a correction with 20 s acoustic context.
  await page.close();
  await freshBrowser();
  await page.goto(address);
  if(process.env.CPU)await el('backend').selectOption('cpu');
  await el('audio').setInputFiles('tests/fixtures/white-nights-ru.opus');
  await waitForResult(page);
  assert.deepEqual(await words(),['Небо','нёбо','небо']);
  const flags=await page.locator('#text .uncertain').allTextContents();
  assert.equal(flags.length,await marked());
  assert.deepEqual(flags,['недостатную','завешенной','кетливой','спломана','Мисованный',
    'сигнать','Liberwalks','роктывым','Вырывал']);
  await page.locator('#text i').filter({hasText:/^нёбо$/u}).dblclick();
  await el('wordValue').waitFor();
  await page.locator('#wordChoices[aria-busy=false]').waitFor({state:'attached'});
  const fileOptions=page.locator('#wordChoices button');
  assert.equal(await fileOptions.first().innerText(),'небо');
  await fileOptions.first().click();
  await el('saveWord').click();
  assert.deepEqual(await words(),corrected);
  await page.setViewportSize({width:360,height:710});
  await el('openDictionary').click();
  await el('observedTitle').click();
  const count=Number((await el('observedTitle').textContent()).match(/\((\d+)\)/)[1]);
  assert.ok(count>96);
  assert.ok(await page.locator('#observedWords button').count()<count);
  await el('observedFilter').fill('НАСТЕНЬКА');
  const match=page.locator('#observedWords button').first();
  assert.equal(await match.innerText(),'Настенька');
  const bounds=await match.boundingBox();
  const save=await el('saveDictionary').boundingBox();
  assert.ok(bounds.y+bounds.height<=save.y);
  console.log('learned',count);
  assert.deepEqual(errors,[]);
  console.log(browser.version(),address,'Russian word review, case, language, dictionary, search, TXT and beam 5 passed');
}finally{await browser.close();server?.close()}
