// Responsive shell, live appearance, timeline, search and timestamped TXT export.
import { chromium, webkit, firefox } from 'playwright';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { enDemo, ruDemo, spec, voiceUrls, stubAppModels, waitForResult, offlineSearch } from './pinned.mjs';
import {rankModelFor} from '../web/rank-models.js';

const kind = ({chromium,webkit,firefox})[process.env.BROWSER || 'chromium'];
const { server, url } = await serve();
const browser = await kind.launch(kind===chromium ?
  { channel:process.env.CHROME_CHANNEL, args:['--mute-audio'] } : {});
const shots = process.env.UI_CAPTURES;
const issues = [];
const en = process.env.PAGE_LANGUAGE === 'en';
const language = en ? 'en' : 'ru';
const model = spec(language);
try {
  if (shots) await mkdir(shots,{recursive:true});
  const page = await browser.newPage({
    locale:en?'en-US':'ru-RU', colorScheme:'light', reducedMotion:'reduce', acceptDownloads:true,
    viewport:{width:1366,height:840}
  });
  page.setDefaultTimeout(45000);
  const searchUrls = [...await offlineSearch(page, language),rankModelFor(language).url];
  page.on('pageerror', e=>issues.push(e.message));
  page.on('request', r=>{
    const u = r.url();
    if (!(voiceUrls.includes(u) || searchUrls.includes(u) || [url,'file:','blob:','data:',model.url].some(prefix=>u.startsWith(prefix))) || r.method()!=='GET') {
      issues.push('Unexpected request '+r.method()+' '+u.slice(0,100));
    }
  });
  await stubAppModels(page,model);
  const local = process.env.STANDALONE;
  await page.goto(local ? pathToFileURL(resolve('target/instant-voice-to-text.html')).href : url);
  const color = () => page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor);
  const select = value => page.locator('input[name=theme][value='+value+']').check();
  const shot = async (name,width,height) => {
    await page.setViewportSize({width,height});
    await page.evaluate(async()=>{
      await document.fonts.ready;
      await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)));
    });
    const info = await page.evaluate(()=>({
      width:document.documentElement.scrollWidth,
      height:document.documentElement.scrollHeight,
      font:document.fonts.check('550 16px Onest',document.querySelector('.picker label').textContent),
      color:getComputedStyle(document.documentElement).backgroundColor
    }));
    if (info.width>width || !info.font) issues.push({name,width,...info});
    if (await page.locator('#example').isVisible()) {
      const demo = await page.locator('#example').boundingBox();
      const file = await page.locator('.model').boundingBox();
      const promise = await page.locator('#localPromise').boundingBox();
      const privacy = await page.locator('#privacy').boundingBox();
      assert.ok(promise.y >= 0 && promise.y + promise.height <= privacy.y);
      assert.ok(privacy.y + privacy.height <= file.y && file.y + file.height <= height,
        'On-device message or file controls outside the viewport at '+width+'×'+height);
      assert.ok(demo.height <= 80 && Math.abs(demo.width-file.width)<1,JSON.stringify(demo));
      assert.ok(await page.locator('#bookTitle').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
      assert.ok(demo.y >= file.y + file.height);
      for (const id of ['browse','record']) {
        const label=page.locator('#'+id+' span');
        assert.ok(await label.evaluate(el=>el.clientHeight<2*parseFloat(getComputedStyle(el).lineHeight)),
          id+' label wrapped at '+width);
      }
    }
    if (await page.locator('#multiplier').isVisible()) {
      assert.ok(await page.locator('#filename').evaluate(e=>e.scrollWidth<=e.clientWidth+1),
        'Sample name clipped at '+width);
      const {player,text,action,parts} = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
        const parts = ['#filename','#localProcessing','#play','#back','#forward','.rate','.track','#factor','.comparison']
          .map(selector => [selector,box(selector)]);
        return {player:box('#timeline'),text:box('#text'),action:box('.above button:not([hidden])'),parts};
      });
      assert.ok(action.bottom<=player.top && action.right<=width, 'File action must stay in the header');
      for (const [i,[selector,a]] of parts.entries()) {
        const label = selector+' at '+width+'×'+height;
        assert.ok(a.width>0 && a.height>0 && a.left>=player.left && a.right<=player.right+1 &&
          a.top>=player.top && a.bottom<=player.bottom+1, 'Outside player '+label);
        for (const [other,b] of parts.slice(i+1)) {
          assert.ok(a.right<=b.left+1 || a.left>=b.right-1 || a.bottom<=b.top+1 || a.top>=b.bottom-1,
            other+' overlaps '+label);
        }
      }
      assert.ok(player.bottom<=text.top && text.height>30 && text.bottom<=height+1);
      assert.ok(await page.locator('#statistics').evaluate(el=>el.scrollWidth<=el.clientWidth+1),
        'Language or word count clipped at '+width);
      for (const action of ['save','copy']) {
        assert.ok(await page.locator('#'+action+' span').evaluate(el =>
          el.clientHeight < 2 * parseFloat(getComputedStyle(el).lineHeight)), action+' label wrapped at '+width);
      }
      assert.ok(await page.locator('#text time').first().isVisible());
    }
    if (shots) await page.screenshot({path:resolve(shots,name+'.png'),animations:'disabled'});
    console.log(name,width,info.width,info.height,info.color);
  };
  await page.locator('#prepare').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'),language);
  assert.equal(await page.locator('#language').inputValue(),language);
  assert.ok(await page.locator('[name=theme][value=auto]').isChecked());
  const light = await color();
  await shot('start-light',1366,840);
  await shot('phone-light',390,844);
  await shot('small-phone',320,568);
  await shot('landscape',670,355);
  await page.emulateMedia({colorScheme:'dark'});
  await page.waitForFunction(bg=>getComputedStyle(document.documentElement).backgroundColor!==bg,light);
  const dark = await color();
  await shot('phone-dark',390,844);
  await shot('start-dark',1366,840);
  await select('light');
  assert.equal(await color(),light);
  await page.reload();
  await page.locator('#prepare').waitFor();
  assert.equal(await color(),light);
  await select('dark');
  await page.emulateMedia({colorScheme:'light'});
  assert.equal(await color(),dark);
  await select('auto');
  assert.equal(await color(),light);
  await page.locator('#language').selectOption('uz-Latin-Russian');
  for (const width of [320,360,540,756,768,930,1024,1160,1440,1920]) {
    await shot('language-'+width,width,800);
  }
  await page.setViewportSize({width:320,height:700});
  for (const backend of ['cpu','auto']) {
    await page.locator('#backend').selectOption(backend);
    const selection = await page.locator('.device').evaluate(el => {
      const style = getComputedStyle(el,'::after');
      return [style.content,style.display,el.lastElementChild.getBoundingClientRect().width];
    });
    assert.match(selection[0],backend==='cpu' ? /CPU/ : en ? /Auto/ : /Авто/);
    assert.notEqual(selection[1],'none');
    assert.ok(selection[2]>0);
  }
  await page.locator('#language').selectOption(language);
  await page.setViewportSize({width:1366,height:840});
  assert.ok(await page.locator('#multiplier').isHidden());
  await page.locator('#example').click();
  await page.locator('#text p').first().waitFor({timeout:180000});
  await page.emulateMedia({colorScheme:'dark'});
  assert.ok(await page.locator('#multiplier').isVisible());
  if(shots) await shot('in-progress',1366,840);
  await waitForResult(page, {timeout:600000});
  assert.match(await page.locator('#status').textContent(),en?/^Done · 01:00:00/:/^Готово · 01:00:00/);
  const factor = page.locator('#factor');
  const speed = await factor.textContent();
  assert.equal(await page.locator('#result .artwork,#result use[href="#night"]').count(),0);
  assert.equal(await page.locator('#audioAmount').innerText(), en?'1 hour':'1 час');
  const [,elapsed,unit] = (await page.locator('#modelTime').innerText())
    .match(en?/^([\d.]+) (ms|s)$/:/^([\d,]+) (мс|с)$/);
  assert.match(await page.locator('#multiplier').getAttribute('title'),
    en?/Downloads and audio preparation are excluded/:/Загрузка и подготовка аудио не учитываются/);
  const numeric = s=>Number(s.replace(/\s|×/g,'').replaceAll(',',en?'':'.'));
  assert.match(speed,en?/^\d[\d,]*(\.\d{1,2})?×$/:/^\d[\d\s]*(,\d{1,2})?×$/);
  // The UI uses 0.1 ms below one second and 0.01 s above it.
  const ms = unit === 'ms' || unit === 'мс';
  const seconds = numeric(elapsed) / (ms ? 1000 : 1);
  const rounding = ms ? .00005 : .005;
  assert.ok(Math.abs(numeric(speed)-3600/seconds) <= .5+3600*rounding/(seconds-rounding)**2);
  const lines = list => list.map(p => {
    const name = p.querySelector('.speaker-name');
    return name ? name.textContent + ' — ' + name.nextElementSibling.textContent.trim() : p.lastElementChild.textContent;
  });
  const rows = await page.locator('#text p').evaluateAll(lines);
  assert.equal(rows.length,en?enDemo.rows:ruDemo.rows);
  assert.equal(await page.locator('#seek').getAttribute('aria-valuetext'),
    en?'00:00 of 01:00:00':'00:00 из 01:00:00');
  assert.equal(await page.locator('#text .stamp').first().getAttribute('aria-label'),
    en?'Jump to 00:00':'Перейти к 00:00');
  assert.equal(await page.locator('.tools [role=switch]').count(),0);
  for (const id of ['copy','save']) {
    assert.match(await page.locator('#'+id).getAttribute('aria-label'),en?/with timestamps/:/с таймкодами/);
  }
  await shot('result-dark',1366,840);
  assert.equal(await page.locator('#text .stamp:visible').count(),rows.length);
  assert.equal(await page.locator('#text .stamp[tabindex="0"]').count(),1);
  await page.emulateMedia({colorScheme:'light'});
  await shot('result-light',1366,840);
  assert.ok(await factor.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)>=70));
  for (const [width,height] of [[320,568],[375,667],[540,720],[541,720],[768,1024],[844,390],[1024,768],[1920,1080]]) {
    await shot('multiplier-'+width,width,height);
  }
  assert.equal(await factor.textContent(),speed);
  await shot('result-phone',390,844);
  await page.locator('#searchAction').click();
  const query=page.locator('#query');
  await query.fill(en?'night':'Александр');
  assert.ok(await page.locator('mark.current').count());
  await query.press('Enter');
  assert.match(await page.locator('#counter').textContent(),/^2 \/ /);
  await shot('find-phone',390,844);
  await query.press('Shift+Enter');
  assert.match(await page.locator('#counter').textContent(),/^1 \/ /);
  for (let i=0;i<4;i++) await query.press('Enter');
  assert.equal(await page.locator('#position').textContent(),'00:00');
  assert.ok(await page.locator('p:has(mark.current) .stamp').isVisible());
  await query.press('Escape');
  assert.ok(await query.isHidden());
  assert.equal(await page.locator('mark.current').count(),0);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'searchAction');
  await page.keyboard.press('/');
  assert.ok(await query.isVisible());
  await query.fill(en?'night':'Александр');
  await page.locator('#searchAction').click();
  assert.equal(await query.inputValue(),'');
  assert.equal(await page.locator('#counter').textContent(),'');
  assert.equal(await page.locator('mark.current').count(),0);
  await page.setViewportSize({width:1366,height:840});
  await query.fill('[.*?]');
  assert.equal(await page.locator('#counter').textContent(),en?'None':'Нет');
  await query.fill(en?'night':'Александр');
  assert.deepEqual(await page.locator('#text p').evaluateAll(lines),rows);
  const times=await page.locator('#text time:visible').allTextContents();
  assert.equal(times.length,rows.length);
  assert.equal(await page.locator('#text .stamp[tabindex="0"]').count(),1);
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#save').click()]);
  const expected=rows.map((line,i)=>`[${times[i]}] ${line}`).join('\n')+'\n';
  assert.ok(await readFile(await download.path(),'utf8')===expected);
  await page.locator('#clearQuery').click();
  assert.equal(await page.locator('mark.current').count(),0);
  assert.equal(await query.inputValue(),'');
  await page.locator('#seek').press('End');
  assert.equal(await page.locator('#position').textContent(),en?enDemo.last:ruDemo.last);
  assert.equal((await page.locator('#text p.target').evaluateAll(lines))[0],rows.at(-1));
  await page.locator('#seek').press('ArrowLeft');
  assert.equal((await page.locator('#text p.target').evaluateAll(lines))[0],rows.at(-2));
  await page.locator('#seek').press('Home');
  assert.equal(await page.locator('#position').textContent(),'00:00');
  await page.locator('#again').click();
  assert.equal(await page.locator('#text p').count(),0);
  assert.equal(await factor.textContent(),'');
  assert.equal(await page.locator('#audioAmount').textContent(),'');
  assert.equal(await page.locator('#modelTime').textContent(),'');
  assert.deepEqual(issues,[]);
  console.log('System mode, overrides, reload, live switch, search, seek and TXT passed.');
} finally {
  await browser.close();
  server.close();
}
