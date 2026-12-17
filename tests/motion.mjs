// Real animation frames and real seek events, without starting a media device.
import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { spec, stubAppModels, waitForResult } from './pinned.mjs';
import { silentMedia } from './silent.mjs';

const browser = await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
const { server, url } = await serve();
const issues = [];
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
  await stubAppModels(page,spec('ru'));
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
  await page.locator('#player').evaluate(a=>{a.currentTime=1717.65;});
  await page.waitForFunction(()=>document.getElementById('position').textContent==='28:37');
  assert.ok(await visible(),'a distant seek must not scroll through all paragraphs');
  const word = await page.locator('.spoken').textContent();
  for (const [width,height] of [[390,844],[844,390],[1120,750],[320,568]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.ok(await visible(), 'resize keeps the current word in view at '+width);
    assert.equal(await page.locator('.spoken').textContent(), word);
  }
  await page.locator('#text').evaluate(pane=>pane.dispatchEvent(new WheelEvent('wheel',{deltaY:200})));
  const follow = await page.locator('#follow').boundingBox();
  const text = await page.locator('#text').boundingBox();
  assert.ok(follow.y>=text.y+text.height && follow.y+follow.height<=568,JSON.stringify({text,follow}));
  await page.locator('#again').click();
  const count = await sampled();
  await page.waitForFunction(n=>window.lightFrames>n+3,count);
  assert.deepEqual(issues,[]);
  console.log('Home lights, reduced motion, zero animation frame requests during transcription, seek, rotation and follow passed.');
} finally {
  await browser.close();
  server.close();
}
