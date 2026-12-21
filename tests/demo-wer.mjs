import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,firefox,webkit} from 'playwright';
import {examples} from '../web/examples.js';
import {serve} from '../scripts/serve.mjs';
import {spec,stubAppModels,stubSearch,waitForResult,offlineAfterDownload} from './pinned.mjs';

// Observed in the independent selective boundary trial on both hours.
// These checks live outside the page and never enter the recognition input.
const expected={
  ru:{words:7603,initial:353,improved:317},
  en:{words:9315,initial:415,improved:397}
};

const published=process.argv.includes('--public'),standalone=process.argv.includes('--standalone');
const {server,url}=published?{url:'https://pfrankov.github.io/tinyasr-gpu/'}:
  standalone?{url:pathToFileURL(resolve('target/instant-voice-to-text.html')).href}:
    await serve(0,{prefix:'/tinyasr-gpu/',directory:process.env.CANDIDATE_DIR});
const kind=({chromium,firefox,webkit})[process.env.BROWSER??'chromium'];
const browser=await kind.launch(kind===chromium?{channel:process.env.CHROME_CHANNEL,args:['--mute-audio']}:undefined);

// Score the actual reader with the separate corpus implementation. Speaker
// names, time labels, paragraph boundaries and UI actions are not ASR words.
function score(reference,text) {
  const python=process.platform==='win32'?'python':'python3';
  return JSON.parse(execFileSync(python,['-B','-X','utf8','-c',`
import json,sys
sys.path.insert(0,"native")
from tinyasr_cuda.score import norm,distance
r=json.load(open(sys.argv[1],encoding="utf-8"))
a=[r["vocabulary"][i] for i in r["words"]]
print(json.dumps([distance(a,norm(sys.stdin.read())),len(a)]))
`,'web/'+reference],{input:text,encoding:'utf8'}));
}

try {
  for (const language of ['ru','en']) {
    const example=examples[language];
    const page=await browser.newPage({locale:language,colorScheme:language==='en'?'light':'dark',
      viewport:{width:1280,height:820}});
    page.setDefaultTimeout(240000);
    const requests=[],failures=[];
    page.on('pageerror',e=>failures.push(e.message));
    page.on('request',req=>{
      if (req.method()!=='GET') failures.push(req.method());
      if (req.url().endsWith('.wer.json')) requests.push(req.url().split('/').at(-1));
    });
    if (!published) {
      await stubAppModels(page,spec(language));
      await stubSearch(page,language);
    }
    await page.goto(url);
    const el=id=>page.locator('#'+id);
    if (standalone) await offlineAfterDownload(page,spec(language));
    if (process.env.CPU) await el('backend').selectOption('cpu');
    assert.deepEqual(requests,[]);
    // Personal spellings and observations must not affect the reference
    // comparison. A manual demo edit also stays in this transcript.
    const stored=()=>page.evaluate(code=>['tinyasr.dictionary','tinyasr.observed.'+code]
      .map(key=>localStorage.getItem(key)),language);
    await page.evaluate(code=>{
      localStorage.setItem('tinyasr.dictionary',JSON.stringify({
        dictionary:['АлекСандр','WonderFul','полЧаса'],vocabulary:{}
      }));
      localStorage.setItem('tinyasr.observed.'+code,JSON.stringify({enabled:true,entries:[['ExampleTerm',-1]]}));
    },language);
    let saved=await stored();
    await el('example').click();
    await waitForResult(page);
    if (process.env.REQUIRE_WEBGPU) assert.equal(await el('engine').innerText(),'WebGPU');
    if (process.env.CPU) assert.match(await el('engine').innerText(),/^CPU/);
    const check=async(stage,previous)=>{
      await el('wer').waitFor({timeout:10000});
      const text=await page.locator('#text p bdi').allTextContents();
      assert.deepEqual(await stored(),saved);
      assert.doesNotMatch(text.join(' '),/АлекСандр|WonderFul/);
      const [edits,words]=score(example.reference,text.join(' '));
      if (stage==='initial' || stage==='improved') {
        const sha256=createHash('sha256').update(text.join(' ')).digest('hex');
        const backend=await el('engine').innerText();
        console.log(JSON.stringify({language,stage,backend,edits,words,sha256}));
        assert.deepEqual([edits,words],[expected[language][stage],expected[language].words],
          language+' '+stage+' demo score');
        // WER ignores speaker labels. A failed local PCM read can leave every
        // word intact while losing the change of reader in the English hour.
        assert.ok(await el('notice').isHidden(),await el('notice').textContent());
        if (language==='en') {
          assert.equal(await el('manageSpeakers').innerText(),'2 speakers');
          const second=page.locator('#text p').filter({has:page.getByText('Speaker 2',{exact:true})}).first();
          assert.equal(await second.locator('time').textContent(),'28:18');
        }
      }
      if (language==='ru' && (stage==='initial' || stage==='improved')) {
        assert.ok(edits/words<0.06,`Russian demo WER too high at ${stage}: ${edits}/${words}`);
        assert.ok(await el('manageSpeakers').isHidden());
        assert.equal(await page.locator('#text .speaker-name').count(),0);
      }
      const rate=new Intl.NumberFormat(language,{style:'percent',minimumFractionDigits:2}).format(edits/words);
      assert.equal(await el('werValue').textContent(),rate);
      assert.equal(await el('werBefore').evaluate(e=>e.hidden),previous===undefined);
      if (previous) assert.equal(await el('werBefore').textContent(),previous+' →');
      assert.ok(await el('wer').evaluate(node=>node.tabIndex<0 &&
        !node.matches('button,a,[role=button],[aria-haspopup],[title]')));
      await el('wer').click();
      assert.equal(await page.locator('#werDialog,dialog[open]').count(),0);
      console.log(language,stage,edits,words,rate,await el('modelTime').textContent());
      return rate;
    };
    async function layout(stage,width,height) {
      await page.setViewportSize({width,height});
      const fits=await page.evaluate(()=>{
        const bar=document.querySelector('#quality');
        const visible=[...bar.children].filter(e=>e.getBoundingClientRect().width);
        return bar.scrollWidth<=bar.clientWidth+1 && visible.every((el,i)=>{
          const r=el.getBoundingClientRect();
          return r.left>=0 && r.right<=innerWidth && (!i || visible[i-1].getBoundingClientRect().right<=r.left+1);
        });
      });
      if (process.env.WER_SHOTS) {
        await page.screenshot({path:resolve(process.env.WER_SHOTS,language+'-'+stage+'-'+width+'.png')});
      }
      assert.ok(fits,language+' '+stage+' quality controls at '+width);
      const visible=await el('localProcessing').evaluate(node=>{
        const r=node.getBoundingClientRect(),box=node.closest('.state').getBoundingClientRect();
        return r.width>0 && r.left>=box.left-1 && r.right<=box.right+1 && r.bottom<=box.bottom+1;
      });
      assert.ok(visible,'local processing label clipped at '+width);
    }
    const initial=await check('initial');
    assert.equal(await el('localProcessing').innerText(),language==='ru'?'Полностью локально':'Fully local');
    assert.ok(await el('localProcessing').isVisible());
    assert.doesNotMatch(await el('improve').getAttribute('title'),/no dictionary|без словар/);
    const baseline=await page.locator('#text p bdi').allTextContents();
    await layout('initial',320,640);
    await layout('initial',1280,820);
    await el('improve').click();
    await page.locator('#improve[data-mode=undo]').waitFor();
    await check('improved',initial);
    const enhanced=await page.locator('#text p bdi').allTextContents();
    if(language==='ru' && kind===chromium){
      assert.match(enhanced.join(' '),/смертельно, а расстанетесь/);
      const [download]=await Promise.all([page.waitForEvent('download'),el('save').click()]);
      const text=await readFile(await download.path(),'utf8');
      assert.match(text,/смертельно,\r?\n\[15:59\] а расстанетесь/);
    }
    for (const [width,height] of [[320,640],[390,844],[668,375],[768,960],[1280,820]])
      await layout('improved',width,height);
    await el('improve').click();
    assert.equal(await check('restored'),initial);
    await page.locator('#text p i').first().click({modifiers:['Alt']});
    assert.match(await el('learnHint').innerText(),language==='ru'?/только в этом примере/:/only to this sample/);
    await el('wordValue').fill('Zyzzyva');
    await el('saveWord').click();
    assert.notEqual(await check('manual'),initial);
    assert.deepEqual(requests,standalone?[]:[example.reference]);
    // A user file with the demo name has no reference.
    await el('audio').setInputFiles({name:example.title+'.opus',mimeType:'audio/wav',
      buffer:await readFile('tests/fixtures/ru.wav')});
    await page.waitForFunction(()=>document.querySelector('#player').duration<60);
    await waitForResult(page);
    assert.ok(await el('wer').isHidden());
    if (language==='ru') assert.match(await el('text').innerText(),/полЧаса/);
    await el('again').click();
    await el('browse').waitFor();
    assert.deepEqual(requests,standalone?[]:[example.reference]);
    // Keep the worker and its loaded word table. Switching back to a
    // sample must still reproduce the original, unedited transcript.
    saved=await stored();
    await el('example').click();
    await waitForResult(page);
    assert.equal(await check('after upload'),initial);
    assert.deepEqual(await page.locator('#text p bdi').allTextContents(),baseline);
    await el('home').click();
    await el('browse').waitFor();
    // The same audio in a fresh profile must use the same ranking, automatic
    // spelling and missing-speech protection without any reference input.
    if (!standalone && !process.env.CPU && kind===chromium) {
      const upload=await browser.newPage({locale:language});
      try {
        if (!published) {
          await stubAppModels(upload,spec(language));
          await stubSearch(upload,language);
        }
        const references=[];
        upload.on('request',r=>{if(r.url().includes('.wer.json')) references.push(r.url())});
        await upload.goto(url);
        await upload.locator('#audio').setInputFiles(resolve('web',example.file));
        await waitForResult(upload,{timeout:180000});
        const words=()=>upload.locator('#text p bdi').allTextContents();
        assert.deepEqual(await words(),baseline,'the first pass differs from an upload');
        assert.ok(await upload.locator('#wer').isHidden());
        await upload.locator('#improve').click();
        await upload.locator('#improve[data-mode=undo]').waitFor({timeout:180000});
        assert.deepEqual(await words(),enhanced,'Improve differs from an upload');
        assert.deepEqual(references,[]);
        console.log(language,'demo and same uploaded hour match in both passes');
      } finally { await upload.close() }
    }
    if (!published && !standalone && language==='ru') {
      // Keep the original audio digest and JSON size. A changed interior
      // word must invalidate the score without affecting the transcript.
      const data=await readFile('web/'+example.reference,'utf8');
      const index=data.indexOf('"words":[')+9;
      const altered=data.slice(0,index)+(data[index]==='1'?'2':'1')+data.slice(index+1);
      assert.equal(Buffer.byteLength(altered),Buffer.byteLength(data));
      assert.equal(JSON.parse(altered).audio,JSON.parse(data).audio);
      await page.route(url+example.reference,r=>r.fulfill({body:altered,contentType:'application/json'}));
      await el('example').click();
      await waitForResult(page);
      await el('wer').waitFor();
      assert.equal(await el('werValue').textContent(),'—');
      assert.deepEqual(await page.locator('#text p bdi').allTextContents(),baseline);
      assert.deepEqual(await stored(),saved);
      assert.ok(await el('notice').isHidden());
      assert.ok(await el('save').isEnabled() && (await el('text').textContent()).length>10000);
      assert.equal(await el('werBefore').textContent(),'');
      assert.equal(await page.locator('#werDialog').count(),0);
    }
    assert.deepEqual(failures,[]);
    await page.close();
  }
} finally {await browser.close();server?.close()}
