import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,firefox,webkit} from 'playwright';
import {examples} from '../web/examples.js';
import {rankModelFor} from '../web/rank-models.js';
import {searchModelFor} from '../web/search-models.js';
import {serve} from '../scripts/serve.mjs';
import {spec,stubAppModels,stubSearch,waitForResult,offlineAfterDownload,voiceUrls} from './pinned.mjs';

// Independent first and Improve scores on both hours with 20/24 s windows.
// These checks live outside the page and never enter the recognition input.
const expected={
  ru:{words:7603,initial:356,improved:318},
  en:{words:9315,initial:432,improved:381}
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
    assert.equal(example.benchmark.tinyasr.edits,expected[language].improved);
    const page=await browser.newPage({locale:language,colorScheme:language==='en'?'light':'dark',
      viewport:{width:1280,height:820}});
    page.setDefaultTimeout(240000);
    const requests=[],failures=[];
    const allowed=new Set([spec(language).url,rankModelFor(language).url,...voiceUrls,
      ...searchModelFor(language).files.map(f=>f.url)]);
    page.on('pageerror',e=>failures.push(e.message));
    page.on('request',req=>{
      if (req.method()!=='GET') failures.push(req.method());
      if (/^https?:/.test(req.url()) && !req.url().startsWith(url) && !req.redirectedFrom() && !allowed.has(req.url()))
        failures.push('Unexpected remote request to '+new URL(req.url()).origin);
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
    // These are fixed measurements on a verified sample. The current
    // document can change independently through Improve, undo and editing.
    const comparison=async()=>{
      const figure=el('modelComparison');
      assert.ok(await figure.isVisible());
      assert.equal(await figure.getByRole('table',{name:/RTX 4090/}).count(),1);
      assert.equal(await figure.locator('button,a,summary,[tabindex]').count(),0);
      assert.match(await el('comparisonTitle').innerText(),/RTX 4090 · CUDA/);
      assert.match(await el('comparisonTitle').innerText(),language==='ru'?/Нативный тест/:/Native benchmark/);
      const rows=await figure.locator('tbody tr').evaluateAll(entries=>entries.map(r=>[
        r.dataset.model,...[...r.cells].slice(1).map(cell=>cell.textContent)
      ]));
      const format=new Intl.NumberFormat(language,{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2}).format;
      const times=ms=>ms<1000
        ? Math.round(ms)+(language==='ru'?' мс':' ms')
        : (ms/1000).toLocaleString(language,{minimumFractionDigits:2,maximumFractionDigits:2})+(language==='ru'?' с':' s');
      const rates=ms=>(3600000/ms).toLocaleString(language,{useGrouping:true,maximumFractionDigits:3600000/ms<10?1:0})+'×';
      assert.deepEqual(rows,Object.entries(example.benchmark).sort((a,b)=>a[1].ms-b[1].ms)
        .map(([name,{edits,ms}])=>[name,times(ms),rates(ms),format(edits/expected[language].words)]));
      const highlighted=await figure.locator('tbody td strong').evaluateAll(nodes=>nodes.map(node=>[
        node.closest('tr').dataset.model,node.closest('td').cellIndex,Number(getComputedStyle(node).fontWeight)>=650
      ]));
      assert.deepEqual(highlighted,[
        ['tinyasr-fast',1,true],['tinyasr-fast',2,true],
        [language==='ru'?'gigaam':'whisper-turbo',3,true]
      ]);
      assert.deepEqual((await figure.locator('tbody th[scope=row]').allTextContents()).sort(),
        ['GigaAM v4 (PyTorch)','Parakeet TDT v3 (NeMo)','TinyASR Fast (WhisperServer)',
          'TinyASR Quality (WhisperServer)','Whisper v3 Turbo (whisper.cpp)']);
    };
    const check=async(stage,previous)=>{
      await el('wer').waitFor({timeout:10000});
      assert.equal(await el('wer').locator('.wer-label').innerText(),'WER');
      const text=await page.locator('#text p bdi').allTextContents();
      assert.deepEqual(await stored(),saved);
      assert.doesNotMatch(text.join(' '),/АлекСандр|WonderFul/);
      const [edits,words]=score(example.reference,text.join(' '));
      if (stage==='initial' || stage==='improved') {
        const sha256=createHash('sha256').update(text.join(' ')).digest('hex');
        const backend=await el('engine').innerText();
        console.log(JSON.stringify({language,stage,backend,edits,words,sha256}));
        if (process.env.REQUIRE_WEBGPU) assert.equal(backend,'WebGPU',language+' '+stage);
        if (process.env.CPU) assert.match(backend,/^CPU/);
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
      assert.equal(await el('wer').getAttribute('aria-controls'),'modelComparison');
      if (stage==='initial' || stage==='after upload') {
        assert.equal(await el('wer').getAttribute('aria-expanded'),'false');
        assert.ok(await el('modelComparison').isHidden());
        await el('wer').click();
        assert.ok(await el('modelComparison').isVisible());
        await el('wer').press('Space');
        assert.ok(await el('modelComparison').isHidden());
        await el('wer').press('Enter');
      }
      assert.equal(await el('wer').getAttribute('aria-expanded'),'true');
      await comparison();
      assert.equal(await page.locator('#werDialog,dialog[open]').count(),0);
      console.log(language,stage,edits,words,rate,await el('modelTime').textContent());
      return rate;
    };
    async function layout(stage,width,height) {
      await page.setViewportSize({width,height});
      const fits=await page.evaluate(()=>{
        const bar=document.querySelector('#quality');
        const visible=[...bar.children].filter(e=>e.getBoundingClientRect().width);
        const middle=selector=>{
          const r=bar.querySelector(selector).getBoundingClientRect();
          return r.y+r.height/2;
        };
        const center=middle('#improve');
        return Math.abs(middle('#werValue')-center)<=1 && Math.abs(middle('#wer svg')-center)<=1 &&
          bar.scrollWidth<=bar.clientWidth+1 && visible.every((el,i)=>{
            const r=el.getBoundingClientRect();
            return r.left>=0 && r.right<=innerWidth && (!i || visible[i-1].getBoundingClientRect().right<=r.left+1);
          });
      });
      if (process.env.WER_SHOTS) {
        await page.screenshot({path:resolve(process.env.WER_SHOTS,language+'-'+stage+'-'+width+'.png')});
      }
      assert.ok(fits,language+' '+stage+' quality controls at '+width);
      const comparisonFits=await el('modelComparison').evaluate(section=>{
        // Both names, including their engine, must stay readable in the actual layout.
        for (const name of section.querySelectorAll('tr[data-model^="tinyasr"] th')) {
          const range=document.createRange();
          range.selectNodeContents(name);
          const rect=range.getBoundingClientRect();
          if (!name.innerText.includes('WhisperServer') || rect.width===0 || rect.height===0) return false;
        }
        const bounds=section.getBoundingClientRect();
        const reader=document.getElementById('text').getBoundingClientRect();
        const tone=getComputedStyle(section).color;
        if (matchMedia('(max-width:760px), (max-height:500px)').matches) {
          for (const row of section.querySelectorAll('tr')) {
            let last;
            for (const cell of row.cells) {
              const range=document.createRange();
              range.selectNodeContents(cell);
              const rect=range.getBoundingClientRect();
              if (last && rect.left-last.right<6) return false;
              last=rect;
            }
          }
        }
        return bounds.width>0 && bounds.left>=0 && bounds.right<=innerWidth+1 &&
          bounds.bottom<=innerHeight+1 && (bounds.bottom<=reader.top+1 || bounds.left>=reader.right-1) &&
          reader.height>30 && reader.bottom<=innerHeight+1 &&
          [...section.querySelectorAll('tbody th,td')].every(node=>{
            const r=node.getBoundingClientRect();
            const style=getComputedStyle(node);
            return style.color===tone && Number(style.fontWeight)<=500 && parseFloat(style.fontSize)<=13 &&
              r.width>0 && r.height>0 && r.left>=bounds.left-1 && r.right<=bounds.right+1 &&
              r.top>=bounds.top-1 && r.bottom<=bounds.bottom+1 && node.scrollWidth<=node.clientWidth+1;
          });
      });
      assert.ok(comparisonFits,language+' '+stage+' comparison layout at '+width+'x'+height);
      const visible=await el('localProcessing').evaluate(node=>{
        const r=node.getBoundingClientRect(),box=node.closest('.state').getBoundingClientRect();
        const rect=id=>document.getElementById(id).getBoundingClientRect();
        return r.width>0 && r.left>=box.left-1 && r.right<=box.right+1 && r.bottom<=box.bottom+1 &&
          rect('filename').top>=rect('timeline').top-1 && box.bottom<=rect('wave').top+2;
      });
      assert.ok(visible,'file status outside the player or overlapping the waveform at '+width);
    }
    const initial=await check('initial');
    assert.equal(await el('localProcessing').innerText(),language==='ru'?'Полностью локально':'Fully local');
    assert.ok(await el('localProcessing').isVisible());
    assert.doesNotMatch(await el('improve').getAttribute('title'),/no dictionary|без словар/);
    const baseline=await page.locator('#text p bdi').allTextContents();
    await layout('initial',320,568);
    await el('searchAction').click();
    await el('query').fill(language==='ru'?'Александр':'night');
    await page.locator('#text mark.current').first().waitFor({timeout:10000});
    for (const [width,height] of [[320,568],[541,320],[568,320]]) {
      await layout('search',width,height);
      await page.waitForFunction(()=>{
        const hit=document.querySelector('#text mark.current').getBoundingClientRect();
        const view=document.getElementById('text').getBoundingClientRect();
        return hit.bottom>view.top && hit.top<view.bottom;
      },null,{timeout:5000});
    }
    await el('searchAction').click();
    await el('query').waitFor({state:'hidden',timeout:5000});
    await layout('initial',320,640);
    for (const width of [761,900,980,1024,1280]) await layout('initial',width,820);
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
    for (const [width,height] of [[320,568],[320,640],[390,844],[540,520],[568,320],[668,375],[768,960],[1024,768],[1280,820]])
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
    assert.ok(await el('modelComparison').isHidden());
    assert.equal(await el('modelScores').locator('tr').count(),0);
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
        assert.ok(await upload.locator('#modelComparison').isHidden());
        await upload.locator('#improve').click();
        await upload.locator('#improve[data-mode=undo]').waitFor({timeout:180000});
        assert.deepEqual(await words(),enhanced,'Improve differs from an upload');
        assert.ok(await upload.locator('#modelComparison').isHidden());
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
      assert.ok(await el('wer').isDisabled());
      assert.ok(await el('modelComparison').isHidden());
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
