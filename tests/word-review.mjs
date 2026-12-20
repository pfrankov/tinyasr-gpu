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
  const page=await browser.newPage({locale:'ru-RU',acceptDownloads:true});
  const errors=[];
  page.setDefaultTimeout(180000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if (r.method()!=='GET'||r.postData()||/н[её]бо/iu.test(decodeURIComponent(r.url()))) errors.push('Unexpected outgoing data');
  });
  if(!published) {
    await stubAppModels(page,spec('ru'));
    await stubSearch(page,'ru');
  }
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
    await el('audio').setInputFiles('tests/fixtures/white-nights-ru.opus');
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
  // The new cut decodes this fused form with a larger margin. Open it
  // through the same explicit editing gesture as other unmarked words.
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
  await page.waitForFunction(()=>document.querySelector('#player').currentTime>2000);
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
  assert.deepEqual(errors,[]);
  console.log(browser.version(),address,'Russian word review, case, language, dictionary, search, TXT and beam 4 passed');
}finally{await browser.close();server?.close()}
