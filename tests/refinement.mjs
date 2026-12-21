// Repeat the real English hour without restarting diarization or playback.
import { chromium, webkit } from 'playwright';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { spec, stubAppModels, stubSearch, voiceUrls, waitForResult } from './pinned.mjs';
import {rankModelFor} from '../web/rank-models.js';

const published=process.argv.includes('--public');
const {server,url}=published?{url:'https://pfrankov.github.io/tinyasr-gpu/'}:await serve(0,{prefix:'/tinyasr-gpu/'});
const kind=process.env.BROWSER==='webkit'?webkit:chromium;
const browser=await kind.launch(kind===chromium?{channel:process.env.CHROME_CHANNEL,args:['--mute-audio']}:undefined);
try {
  const page=await browser.newPage({locale:'en-US',reducedMotion:'reduce',viewport:{width:1270,height:850}});
  const failures=[],downloads=[];
  page.on('pageerror',e=>failures.push(e.message));
  await page.addInitScript(()=>{
    window.passes=[];
    window.speakerCuts=[];
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...args){
      if (data?.type==='packets' && data.gaps) speakerCuts.push([...data.gaps]);
      // A feature worker sees the same beam. Only the recognizer owns
      // the model request port and receives the language with it.
      if (data?.port && data.language && data.size && data.beam) {
        passes.push({beam:data.beam,size:data.size,language:data.language,rank:data.useTable && !data.acousticOnly});
        if (data.beam===5) window.secondPass=this;
      }
      return post.call(this,data,...args);
    };
  });
  page.on('request',r=>{
    if(r.method()!=='GET') failures.push(r.method());
    if(r.url().startsWith('https://')) downloads.push(r.url());
  });
  page.setDefaultTimeout(90000);
  if (!published) {
    await stubAppModels(page,spec('en'));
    await stubSearch(page,'en');
  }
  await page.goto(process.env.STANDALONE?pathToFileURL(resolve('target/instant-voice-to-text.html')).href:url);
  const el=id=>page.locator('#'+id);
  await el('example').click();
  await waitForResult(page,{timeout:300000});
  assert.equal(downloads.filter(u=>u===rankModelFor('en').url).length,1,'use the same ranking table as uploads');
  assert.equal(await page.evaluate(()=>passes[0].rank),true);
  if (process.env.REQUIRE_WEBGPU) assert.equal(await el('engine').innerText(),'WebGPU');
  await el('manageSpeakers').click();
  const timing=await el('speakerTiming').innerText();
  await page.locator('#speakerList input').first().fill('Alice');
  await page.keyboard.press('Escape');
  const first=page.locator('#text p').first();
  await first.locator('i').nth(2).click({modifiers:['Alt']});
  const corrected='Ada Lovelace';
  await el('wordValue').fill(corrected);
  await el('saveWord').click();
  assert.match(await first.innerText(),/Alice/);
  assert.match(await first.innerText(),/Ada Lovelace/);
  await el('query').fill(corrected);
  await page.waitForSelector('#text mark.current');
  assert.equal(await page.locator('#text mark.current').innerText(),corrected);
  const snapshot=async()=>page.evaluate(()=>{
    const get=id=>document.getElementById(id);
    return {soundtrack:get('player').src,time:get('player').currentTime,words:get('text').textContent,
      speed:get('factor').textContent,voices:get('manageSpeakers').textContent,query:get('query').value,
      statistics:get('statistics').textContent,wer:get('werValue').textContent};
  });
  await el('wer').waitFor();
  const before=await snapshot();
  assert.match(before.wer,/^\d+\.\d\d%$/);
  const running=()=>page.waitForFunction(()=>{
    const progress=document.getElementById('progress');
    return !progress.hidden && progress.value>0 && progress.value<1 &&
      !document.getElementById('multiplier').hidden && document.getElementById('detail').textContent.includes('%');
  });
  const readingTop=()=>el('text').evaluate(e=>e.getBoundingClientRect().top);
  const top=await readingTop();
  await el('improve').click();
  await el('stop').waitFor({timeout:4000});
  assert.ok(await el('result').evaluate(result=>result.classList.contains('processing')));
  assert.ok(await el('again').isHidden() && await el('improve').isHidden() && await el('reviewWords').isHidden());
  assert.equal(await el('reviewHint').innerText(),'Showing the previous transcript');
  assert.equal(await el('refineProgress').count(),0);
  await running();
  assert.equal((await snapshot()).words,before.words);
  assert.equal((await snapshot()).statistics,before.statistics);
  assert.ok(Math.abs((await readingTop())-top)<1,'starting a new pass moved the transcript');
  await el('stop').click();
  await page.waitForSelector('#improve[data-mode="improve"]');
  assert.ok(await el('stop').isHidden() && await el('progress').isHidden());
  assert.deepEqual(await snapshot(),before);
  assert.ok(await el('improve').evaluate(e=>e===document.activeElement),'lost focus on Stop');
  const runs=await page.evaluate(()=>passes);
  assert.deepEqual(runs.map(r=>r.beam),[1,5]);
  assert.deepEqual(runs[1],{...runs[0],beam:5});
  // An error after the first decoded window must not publish a partial
  // improvement or leave the retry button locked.
  await el('improve').click();
  await running();
  await page.evaluate(()=>secondPass.dispatchEvent(new ErrorEvent('error',{message:'interrupted'})));
  await el('notice').waitFor();
  assert.match(await el('notice').textContent(),/unchanged/);
  assert.deepEqual(await snapshot(),before);
  assert.ok(await el('stop').isHidden() && await el('progress').isHidden());
  assert.ok(await el('again').isVisible() && await el('improve').isEnabled());
  const modelCount=()=>downloads.filter(x=>x===spec('en').url || x===rankModelFor('en').url || voiceUrls.includes(x)).length;
  const count=modelCount();
  await el('improve').click();
  await page.waitForSelector('#improve[data-mode="undo"]',{timeout:300000});
  if (process.env.REQUIRE_WEBGPU) assert.equal(await el('engine').innerText(),'WebGPU');
  assert.equal(await el('notice').isVisible(),false,await el('notice').innerText());
  await el('wer').waitFor();
  assert.equal(await el('werBefore').textContent(),before.wer+' →');
  const after=await snapshot();
  assert.deepEqual(await page.evaluate(()=>passes.map(r=>r.beam)),[1,5,5,5]);
  const cuts=await page.evaluate(()=>speakerCuts);
  assert.equal(cuts.length,3);
  for (const positions of cuts) {
    assert.deepEqual(positions,cuts[0]);
    assert.equal(positions.length,2);
    assert.ok(positions[0]/50<1699 && positions[1]/50>1697,'Missing change of reader');
  }
  assert.equal(await el('phase').textContent(),'Improved');
  assert.equal(await el('stop').isHidden(),true);
  assert.equal(await el('progress').isHidden(),true);
  assert.equal(after.time,before.time);
  assert.equal(after.soundtrack,before.soundtrack);
  assert.equal(after.voices,before.voices);
  assert.notEqual(after.words,before.words);
  assert.equal(after.query,corrected);
  assert.equal(await page.locator('#text mark.current').innerText(),corrected);
  assert.match(await first.innerText(),/Alice/);
  await el('manageSpeakers').click();
  assert.equal(await el('speakerTiming').innerText(),timing);
  await el('showSpeakers').uncheck();
  assert.match(await first.innerText(),/Ada Lovelace/);
  await el('showSpeakers').check();
  await page.keyboard.press('Escape');
  await el('improve').click();
  await el('wer').waitFor();
  const restored=await snapshot();
  assert.deepEqual(restored,before);
  assert.equal(modelCount(),count);
  await el('improve').click();
  await el('stop').waitFor();
  const released=page.workers().map(worker=>worker.waitForEvent('close',{timeout:15000}));
  await el('home').click();
  await el('browse').waitFor();
  await Promise.all(released);
  assert.equal(page.workers().length,0);
  assert.equal(await el('text').textContent(),'');
  assert.deepEqual(failures,[]);
  console.log(browser.version(),'speaker names, correction, active search, player, cancellation, commit and undo on the English hour passed.');
} finally {await browser.close();server?.close()}
