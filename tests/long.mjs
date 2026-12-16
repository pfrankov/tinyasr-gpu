// Run against a built page with a long spoken recording. The file is selected
// locally, never posted to our static server. Both downloads are read back.
import { chromium, firefox, webkit } from 'playwright';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { spec, stubModel, offlineAfterDownload } from './pinned.mjs';
import { silentMedia } from './silent.mjs';
const en=process.env.PAGE_LANGUAGE==='en';
const language=en?'en':'ru';
const model=spec(language);

const files=process.argv.slice(2);
if(!files.length) files.push('--example');
const kind=({chromium,firefox,webkit})[process.env.BROWSER || 'chromium'];
const browser=await kind.launch(kind===chromium?{channel:process.env.CHROME_CHANNEL,args:['--mute-audio']}:{});
const {server,url}=await serve(0,{prefix:'/tinyasr-gpu/'});
try {
  const page=await browser.newPage({acceptDownloads:true, locale:en?'en-GB':'ru-RU'});
  await page.addInitScript(silentMedia);
  // Capture copy requests without touching the system clipboard.
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.lastCopy=text;}}});
  });
  const problems=[];
  page.on('pageerror',e=>problems.push(e.message));
  page.on('request',req=>{
    if(req.method()!=='GET' || (req.url()!==model.url&&!req.url().startsWith(url)&&!req.url().startsWith('blob:')&&!req.url().startsWith('file:'))) {
      problems.push(req.url().slice(0,100));
    }
  });
  await page.addInitScript(()=>{
    const slice=Blob.prototype.slice;
    globalThis.largestRead=0;
    Blob.prototype.slice=function(start,end,...args){
      globalThis.largestRead=Math.max(globalThis.largestRead, end-start);
      return slice.call(this,start,end,...args);
    };
  });
  await stubModel(page,model);
  await page.goto(process.env.STANDALONE?pathToFileURL(resolve('target/instant-voice-to-text.html')).href:url);
  if(process.env.STANDALONE) await offlineAfterDownload(page,model);
  assert.equal(await page.locator('html').getAttribute('lang'),language);
  assert.equal(await page.locator('#language').inputValue(),language);
  for (const file of files) {
    if (file === '--example') {
      await page.locator('#example').click();
    } else {
      if ((await stat(file)).size===0) throw Error('Empty input');
      await page.locator('#audio').setInputFiles(file);
    }
    await page.locator('#again').waitFor({timeout:600000});
    assert.equal(await page.locator('#notice').isVisible(),false,await page.locator('#notice').textContent());
    const status=await page.locator('#status').textContent();
    assert.match(status,en?/^Done/:/^Готово/);
    const backend=await page.locator('#engine').textContent();
    if(process.env.REQUIRE_WEBGPU==='1') assert.equal(backend,'WebGPU');
    const rows=await page.locator('#text p').evaluateAll(list=>list.map(el=>({
      time:el.querySelector('time').textContent, text:el.querySelector('span').textContent
    })));
    assert.ok(rows.length>1);
    if(file === '--example') {
      assert.match(status,en?/Done · 01:00:00/:/Готово · 01:00:00/);
      assert.equal(await page.locator('#text').getAttribute('lang'),language);
      if (en) {
        assert.equal(rows.length,273);
        assert.match(rows[0].text,/It was a wonderful night/i);
        assert.match(rows.map(row=>row.text).join(' '),/you have survived/i);
        assert.match(rows.at(-1).text,/by day or by night/i);
        assert.equal(await page.locator('#filename').textContent(),'White Nights.opus');
      } else {
        assert.equal(rows.length,277);
        assert.match(rows[0].text,/Ночь первая/i);
        assert.match(rows.at(-1).text,/как бабушка/i);
        assert.equal(await page.locator('#filename').textContent(),'Белые ночи.opus');
      }
    }
    assert.equal(await page.locator('#text time:visible').count(),rows.length);
    const expected=rows.map(r=>`[${r.time}] ${r.text}`).join('\n');
    await page.locator('#copy').click();
    assert.ok(await page.evaluate(text=>window.lastCopy===text,expected));
    const [dl]=await Promise.all([page.waitForEvent('download'),page.locator('#save').click()]);
    if (file==='--example') assert.equal(dl.suggestedFilename(),en?'White Nights.txt':'Белые ночи.txt');
    const actual=await readFile(await dl.path(),'utf8');
    assert.equal(actual.length,expected.length+1);
    assert.ok(actual===expected+'\n');
    const maxRead=await page.evaluate(()=>globalThis.largestRead);
    assert.ok(maxRead>0 && maxRead<=524288);
    assert.equal(await page.evaluate(()=>previewOnly.starts),0);
    const speed=await page.locator('#factor').textContent();
    assert.match(speed,/×$/);
    console.log({language,file,status,speed,backend,segments:rows.length,maxRead,finalTime:rows.at(-1).time});
    await page.locator('#again').click();
  }
  assert.deepEqual(problems,[]);
} finally {
  await browser.close();
  server.close();
}
