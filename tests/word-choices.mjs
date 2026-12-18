// Real recognition and keyboard/touch choices. Only local tests intercept
// the weight responses. The public check uses a fresh browser profile.
import {chromium,firefox,webkit} from 'playwright';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {serve} from '../scripts/serve.mjs';
import {spec,stubAppModels,stubSearch,waitForResult} from './pinned.mjs';

const published=process.argv.includes('--public');
const kind=({chromium,firefox,webkit})[process.env.BROWSER||'chromium'];
const {server,url}=published?{url:'https://pfrankov.github.io/tinyasr-gpu/'}:await serve(0,{prefix:'/tinyasr-gpu/'});
const browser=await kind.launch(kind===chromium?{channel:process.env.CHROME_CHANNEL,args:['--mute-audio']}:undefined);
try {
  const p=await browser.newPage({locale:'ru-RU',acceptDownloads:true,viewport:{width:1260,height:840}});
  const errors=[],network=[];
  p.setDefaultTimeout(90000);
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{
    if (r.method()!=='GET' || r.postData() || /новый тест|полчасика/iu.test(decodeURIComponent(r.url()))) errors.push(r.method());
    if (r.url()===spec('ru').url) network.push('weights');
  });
  if (!published) {
    await stubAppModels(p,spec('ru'));
    await stubSearch(p,'ru');
    // Let the user type before the real worker starts the last lookup.
    await p.addInitScript(()=>{
      window.Worker=class extends Worker {
        postMessage(message,transfer) {
          if (message.type==='alternatives' && window.typeFirst) {
            window.typeFirst=false;
            window.resumeCheck=()=>super.postMessage(message,transfer);
            return;
          }
          return super.postMessage(message,transfer);
        }
      };
    });
  }
  const el=id=>p.locator('#'+id);
  const field=el('wordValue'), choices=p.locator('#wordChoices button');
  const word=label=>p.locator('#text i').filter({hasText:new RegExp('^'+label+'$')}).first();
  const choice=label=>choices.filter({hasText:label}).first();
  const review=async()=>{
    await p.locator('#wordDialog[open]').waitFor();
    await p.locator('#wordChoices[aria-busy=false]').waitFor({state:'attached',timeout:15000});
  };
  await p.goto(process.env.STANDALONE?pathToFileURL(resolve('target/instant-voice-to-text.html')).href:url);
  await el('language').selectOption('ru');
  await el('openDictionary').click();
  await el('dictionaryTerms').fill('тридцать минут | полчаса\nполчасика');
  await el('saveDictionary').click();
  if (process.env.CPU) await el('backend').selectOption('cpu');
  await el('audio').setInputFiles('tests/fixtures/ru.wav');
  await waitForResult(p);
  await el('improve').waitFor();
  const initial=await el('text').textContent();
  const saved=()=>p.evaluate(()=>localStorage.getItem('tinyasr.dictionary'));
  const dictionary=await saved();
  await word('полчаса').click();
  await review();
  assert.equal(await field.inputValue(),'тридцать минут');
  assert.ok(await choice('полчасика').isVisible());
  assert.ok((await choices.allTextContents()).every(text=>!/^\d+ часа$/u.test(text)));
  await choice('полчасика').click();
  assert.equal(await field.inputValue(),'полчасика');
  assert.equal(await choice('полчасика').getAttribute('aria-pressed'),'true');
  assert.equal(await el('text').textContent(),initial);
  assert.equal(await saved(),dictionary);
  await p.keyboard.press('Escape');
  assert.equal(await el('text').textContent(),initial);
  await word('полчаса').click();
  await review();
  await field.focus();
  await p.keyboard.press('ArrowDown');
  assert.equal(await choices.first().evaluate(b=>document.activeElement===b),true);
  await p.keyboard.press('ArrowRight');
  assert.equal(await choice('полчасика').evaluate(b=>document.activeElement===b),true);
  await p.keyboard.press('Enter');
  assert.equal(await field.inputValue(),'полчасика');
  await el('saveWord').click();
  assert.match(await el('text').textContent(),/уделить полчасика и прогуляться/);
  assert.equal(JSON.parse(await saved()).vocabulary.ru[0].text,'полчасика');
  await p.setViewportSize({width:360,height:650});
  if (!published) await p.evaluate(()=>{window.typeFirst=true;});
  await word('полчасика').click({modifiers:['Alt']});
  await field.fill('новый тест');
  if (!published) {
    await p.waitForFunction(()=>Boolean(window.resumeCheck),null,{timeout:6000});
    assert.equal(await el('wordChoices').getAttribute('aria-busy'),'true');
    await p.evaluate(()=>window.resumeCheck());
  }
  await review();
  assert.equal(await field.inputValue(),'новый тест');
  assert.ok(await field.evaluate(input=>input===document.activeElement));
  assert.equal(await p.locator('#wordChoices [aria-pressed=true]').count(),0);
  assert.ok(await el('wordDialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
  await el('saveWord').click();
  assert.match(await el('text').textContent(),/уделить новый тест и прогуляться/);
  assert.equal(JSON.parse(await saved()).vocabulary.ru.at(-1).text,'новый тест');
  await p.setViewportSize({width:1260,height:840});
  await el('query').fill('новый тест');
  assert.equal(await p.locator('#text mark.current').innerText(),'новый тест');
  const [download]=await Promise.all([p.waitForEvent('download'),el('save').click()]);
  assert.match(await readFile(await download.path(),'utf8'),/уделить новый тест и прогуляться/);
  await el('improve').click();
  await p.locator('#improve[data-mode=undo]').waitFor();
  assert.match(await el('text').textContent(),/уделить новый тест и прогуляться/);
  assert.equal(network.length,1);
  assert.deepEqual(errors,[]);
  console.log(browser.version(),await el('engine').textContent(),'word choices, custom text, keyboard, persistence, search, TXT and improvement passed');
}finally{await browser.close();server?.close()}
