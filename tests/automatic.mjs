// A real low-margin name in White Nights. Extract its original ASR window
// in memory, without introducing a separate fixture or an inference mock.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { spec, stubAppModels, stubSearch, waitForResult } from './pinned.mjs';

const published=process.argv.includes('--public');
const {server,url}=published?{url:'https://pfrankov.github.io/tinyasr-gpu/'}:await serve(0,{prefix:'/tinyasr-gpu/'});
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page=await browser.newPage({locale:'en-US',acceptDownloads:true});
  page.setDefaultTimeout(120000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if (r.method()!=='GET' || r.postData() || /p[eu]tersburg|private-test/i.test(decodeURIComponent(r.url()))) {
      errors.push('Unexpected outgoing data');
    }
  });
  if (!published) {
    await stubAppModels(page,spec('en'));
    await stubSearch(page,'en');
  }
  const el=id=>page.locator('#'+id);
  const history=()=>page.evaluate(async()=>{
    const {personalDictionary}=await import('./personal.js');
    return personalDictionary(localStorage).history('en');
  });
  const finish=async()=>{
    await waitForResult(page);
    await el('improve').waitFor();
    assert.ok(await el('notice').isHidden(),await el('notice').innerText());
    if (process.env.REQUIRE_WEBGPU) assert.equal(await el('engine').innerText(),'WebGPU');
    return el('text').textContent();
  };
  await page.goto(url);
  const audio=await page.evaluate(async()=>{
    const [{default:init,AudioFile},{playbackPart,playbackWave},example]=await Promise.all([
      import('./tinyasr.js'),import('./soundtrack.js'),fetch('./example-en.opus').then(r=>r.arrayBuffer())
    ]);
    await init();
    const data=new Uint8Array(example);
    const reader=await AudioFile.open({read:async (a,b)=>data.subarray(a,b)},data.length);
    try {
      let total=0;
      const context=[],single=[];
      const start=202832*160, occurrence=247460*160, end=248834*160;
      for (let samples;(samples=await reader.next_pcm());) {
        // Use the original passages and listening targets when the file
        // planner changes its earlier cuts.
        if (total+samples.length>start)
          context.push(playbackPart(samples.subarray(Math.max(0,start-total),end-total)));
        if (total+samples.length>occurrence)
          single.push(playbackPart(samples.subarray(Math.max(0,occurrence-total),end-total)));
        total+=samples.length;
        if (total>=end) {
          // The longer excerpt has two clear mentions, just short of an
          // automatic name correction. It exercises side-by-side listening.
          window.comparison=playbackWave(context);
          const blob=playbackWave(single);
          return new Promise(resolve=>{
            const file=new FileReader();
            file.onload=()=>resolve(file.result.split(',')[1]);
            file.readAsDataURL(blob);
          });
        }
      }
    } finally {reader.free()}
  });
  async function clip(reload=true) {
    if (reload) await page.reload();
    if (process.env.CPU) await el('backend').selectOption('cpu');
    await el('audio').setInputFiles({name:'private-test.wav',mimeType:'audio/wav',buffer:Buffer.from(audio,'base64')});
    return finish();
  }
  const raw=await clip(false);
  console.log('single excerpt',await el('engine').innerText(),raw);
  assert.match(raw,/Putersburg/);
  assert.ok(!(await history()).words.includes('Petersburg'));
  await el('home').click();
  await el('browse').waitFor();
  await page.evaluate(()=>{
    const picker=document.getElementById('audio'), files=new DataTransfer();
    files.items.add(new File([window.comparison],'private-test-longer.wav',{type:'audio/wav'}));
    delete window.comparison;
    picker.files=files.files;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
  });
  assert.match(await finish(),/Putersburg/);
  await el('reviewWords').click();
  assert.equal(await el('wordValue').inputValue(),'Petersburg');
  assert.match(await el('wordSource').innerText(),/recording/);
  assert.ok(await el('listenSource').isVisible());
  await el('listenWord').click();
  await page.waitForFunction(()=>!document.getElementById('player').paused && document.getElementById('player').currentTime>400);
  await el('listenSource').click();
  await page.waitForFunction(()=>!document.getElementById('player').paused && document.getElementById('player').currentTime<6);
  assert.equal(await el('listenWord').getAttribute('data-playing'),null);
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.getElementById('player').paused);
  await page.reload();
  if (process.env.CPU) await el('backend').selectOption('cpu');
  // Exercise learning on a user file, outside the isolated demo.
  await el('audio').setInputFiles('web/example-en.opus');
  const hour=await finish();
  assert.doesNotMatch(hour,/Putersburg/);
  assert.match(hour,/Petersburg sky/);
  assert.ok((await history()).strong.includes('Petersburg'));
  assert.equal(await el('manageSpeakers').isVisible(),true);
  console.log('hour',await el('engine').innerText(),await el('factor').innerText(),await el('reviewHint').textContent());
  await el('query').fill('Petersburg sky');
  assert.equal(await page.locator('#text mark.current').innerText(),'Petersburg sky');
  const [download]=await Promise.all([page.waitForEvent('download'),el('save').click()]);
  const txt=await readFile(await download.path(),'utf8');
  assert.match(txt,/\[41:\d+\].*Petersburg sky/);
  assert.doesNotMatch(txt,/Putersburg/);
  const before=await history();
  await el('improve').click();
  await page.waitForSelector('#improve[data-mode="undo"]',{timeout:300000});
  assert.match(await el('text').textContent(),/Petersburg sky/);
  assert.deepEqual(await history(),before);
  await page.reload();
  await el('language').selectOption('ru');
  await el('openDictionary').click();
  assert.ok(await el('observed').isHidden());
  await page.keyboard.press('Escape');
  assert.equal(await clip(),raw.replace('Putersburg','Petersburg'));
  const name=page.locator('#text i').filter({hasText:'Petersburg'});
  assert.equal(await name.count(),1);
  assert.equal(await page.locator('#text .uncertain').filter({hasText:'Petersburg'}).count(),0);
  await name.click({modifiers:['Alt']});
  assert.equal(await el('wordValue').inputValue(),'Petersburg');
  assert.match(await el('wordSource').textContent(),/automatic/);
  assert.ok(await el('listenSource').isHidden());
  assert.ok(await el('acceptWord').isHidden());
  // Saving the automatic spelling as-is promotes it to the dictionary.
  assert.equal(await el('rememberWord').count(),0);
  await el('saveWord').click();
  await el('openDictionary').click();
  assert.equal(await el('learnedList').textContent(),'Petersburg');
  await page.locator('#learnedList button').click();
  await el('saveDictionary').click();
  assert.equal(await clip(),raw.replace('Putersburg','Petersburg'));
  await name.click({modifiers:['Alt']});
  await el('wordValue').fill('Peterborough');
  await el('saveWord').click();
  assert.match(await clip(),/Peterborough sky/);
  await el('openDictionary').click();
  await el('observedTitle').click();
  await el('observedFilter').fill('petersburg');
  assert.match(await el('observedWords').innerText(),/Petersburg/);
  await el('forgetHistory').click();
  await el('rememberHistory').uncheck();
  await el('saveDictionary').click();
  assert.match(await clip(),/Peterborough sky/);
  assert.deepEqual(await history(),{enabled:false,words:[],strong:[]});
  assert.deepEqual(errors,[]);
  console.log(browser.version(),url,'in-file and cross-file automatic spellings, language isolation, search, TXT, beam 5 and user priority passed');
} finally { await browser.close();server?.close() }
