// Real animation frames and real seek events, without starting a media device.
import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { spec, voiceUrls, stubAppModels, waitForResult } from './pinned.mjs';
import { silentMedia } from './silent.mjs';

const browser = await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
const { server, url } = await serve();
const issues = [];
const speech = Promise.withResolvers(), voices = Promise.withResolvers();
try {
  const page = await browser.newPage({ locale:'ru-RU', viewport:{width:1366,height:840}, reducedMotion:'no-preference' });
  await page.addInitScript(silentMedia);
  await page.addInitScript(() => {
    window.lightFrames = 0;
    window.processing = { draws:0, requests:0 };
    const busy = () => document.getElementById('result')?.classList.contains('processing');
    window.testFrame = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => {
      if (busy()) window.processing.requests++;
      return window.testFrame(callback);
    };
    const draw = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function(...args) {
      if (this.canvas.id === 'lights') window.lightFrames++;
      if (busy()) window.processing.draws++;
      return draw.apply(this,args);
    };
  });
  page.on('pageerror',e=>issues.push(e.message));
  const model = spec('ru');
  await stubAppModels(page,model);
  // Let the voice model reach the device while the speech download is stalled.
  await page.route(model.url,async r=>{await speech.promise; await r.fallback();});
  for (const url of voiceUrls) await page.route(url,async r=>{await voices.promise; await r.fallback();});
  await page.goto(process.env.STANDALONE ? pathToFileURL(resolve('target/instant-voice-to-text.html')).href : url);
  const sampled = () => page.evaluate(() => window.lightFrames);
  const settled = async () => {
    await page.evaluate(()=>new Promise(done=>window.testFrame(()=>window.testFrame(done))));
    const snapshot = await sampled();
    await page.evaluate(() => new Promise(done=>setTimeout(done,250)));
    assert.equal(await sampled(),snapshot);
  };
  await page.waitForFunction(()=>window.lightFrames>4);
  assert.equal(await page.locator('#motion').count(),0);
  assert.equal(await page.getByText('Пауза анимации').count(),0);
  await page.mouse.move(370,310);
  await page.emulateMedia({reducedMotion:'reduce'});
  await settled();
  await page.emulateMedia({reducedMotion:'no-preference'});
  const resumed = await sampled();
  await page.waitForFunction(n=>window.lightFrames>n+3,resumed);
  await page.locator('#example').click();
  const glow = page.locator('#downloadLight');
  await glow.waitFor();
  const animations = () => glow.evaluate(el=>el.getAnimations({subtree:true}).length);
  assert.ok(await animations()>0);
  assert.equal(await page.locator('#received').textContent(),'0 %');
  assert.ok(await page.locator('#multiplier').isHidden());
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await animations(),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await glow.waitFor();
  assert.ok(await animations()>0);
  await settled();
  assert.deepEqual(await page.locator('#lights').evaluate(el=>[el.width,el.height]),[0,0]);
  voices.resolve();
  await glow.waitFor({state:'hidden'});
  assert.ok(await page.locator('#transfer').isVisible());
  assert.equal(await animations(),0);
  speech.resolve();
  await page.locator('#text p').first().waitFor({timeout:120000});
  assert.equal(await page.locator('#result canvas').count(),0);
  assert.equal(await page.evaluate(()=>document.getAnimations().filter(a=>
    a.effect.getTiming().iterations===Infinity).length),0);
  await settled();
  await waitForResult(page, {timeout:600000});
  assert.deepEqual(await page.evaluate(()=>window.processing),{draws:0,requests:0});
  assert.match(await page.locator('#waveBars').getAttribute('d'), /v[1-9]/);
  await page.locator('#play').click();
  const visible = () => page.evaluate(() => {
    const pane = document.getElementById('text').getBoundingClientRect();
    const word = document.querySelector('#text .spoken')?.getBoundingClientRect();
    return word?.top > pane.top && word.bottom < pane.bottom && !window.scrollY;
  });
  // On the 20 s grid «оборвёт» spans 28:36.72–28:37.04 before a pause.
  await page.locator('#player').evaluate(a=>{a.currentTime=1716.88;});
  await page.waitForFunction(()=>document.getElementById('position').textContent==='28:36');
  assert.ok(await visible(),'a distant seek must not scroll through all paragraphs');
  const word = await page.locator('.spoken').textContent();
  assert.match(word,/^оборв[её]т$/i);
  for (const [width,height] of [[390,844],[844,390],[1120,750],[320,568]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.ok(await visible(), 'resize keeps the current word in view at '+width);
    assert.equal(await page.locator('.spoken').textContent(), word);
  }
  await page.locator('#player').evaluate(a=>{a.currentTime=1717.65;});
  await page.waitForFunction(()=>!document.querySelector('#text .spoken'));
  assert.equal(await page.locator('#text p.target').count(),1);
  await page.locator('#text').evaluate(pane=>pane.dispatchEvent(new WheelEvent('wheel',{deltaY:200})));
  const follow = await page.locator('#follow').boundingBox();
  const text = await page.locator('#text').boundingBox();
  assert.ok(follow.y>=text.y+text.height && follow.y+follow.height<=568,JSON.stringify({text,follow}));
  const workers = page.workers();
  const urlBefore = await page.locator('#player').getAttribute('src');
  await Promise.all([...workers.map(w=>w.waitForEvent('close',{timeout:5000})),page.locator('#home span').click()]);
  await page.locator('#browse').waitFor();
  assert.equal(page.workers().length,0);
  assert.equal(await page.locator('#player').getAttribute('src'),null);
  assert.ok(await page.evaluate(url=>previewOnly.revoked.includes(url),urlBefore));
  assert.equal(await page.locator('#waveBars').getAttribute('d'),null);
  assert.equal(await animations(),0);
  const count = await sampled();
  await page.waitForFunction(n=>window.lightFrames>n+3,count);
  assert.deepEqual(issues,[]);
  console.log('Download lights stop before voice inference. Home, reduced motion, playback, worker and audio cleanup passed.');
} finally {
  voices.resolve();
  speech.resolve();
  await browser.close();
  server.close();
}
