// Exercise model lifecycle through the UI and verify the network boundary.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { archive, reply, spec, stubAppModels, stubSearch, stubSpeakers, stubAuxiliary, voiceUrls, waitForResult } from './pinned.mjs';
import {rankModelFor} from '../web/rank-models.js';
import {searchModelFor} from '../web/search-models.js';

const { server, url } = await serve();
const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL, args:['--mute-audio']});
const ru = spec('ru');
const failures = [];

async function open(blocked = false) {
  const page = await browser.newPage({ locale:'ru-RU' });
  page.setDefaultTimeout(45000);
  const traffic = [];
  page.on('pageerror', e => failures.push(e.message));
  page.on('request', req => {
    if (req.method() !== 'GET' || req.postData() !== null) failures.push('Unexpected outbound data');
    if (req.url().startsWith(url) || req.url().startsWith('blob:')) return;
    if (req.headers().referer || req.headers().cookie) failures.push('Unexpected identifying header');
    traffic.push(req.url());
  });
  if (blocked) {
    await page.addInitScript(() => Object.defineProperty(window,'indexedDB',{
      get() {throw new DOMException('Storage disabled','SecurityError');}
    }));
  }
  await page.goto(url);
  await page.locator('#prepare').waitFor();
  return {page, traffic};
}

async function state(page, code='ru') {
  return page.evaluate(async code => (await import('./transcriber.js')).modelState(code),code);
}

try {
  const { page, traffic } = await open();
  const select = code => page.locator('#language').selectOption(code);
  const prepare = page.locator('#prepare');
  await page.locator('#example').focus();
  await select('ja');
  assert.equal(await page.locator('#example').isVisible(),false);
  await select('de');
  await select('ru');
  await page.locator('#audio').setInputFiles({name:'not-audio.wav',mimeType:'audio/wav',buffer:Buffer.alloc(10)});
  await page.locator('#notice').waitFor();
  await page.locator('#again').click();
  assert.deepEqual(traffic,[]);

  // Scheduling must see chunks smaller than one percent even while the
  // UI rounds them to zero. Abort mid-gzip and verify nothing was saved.
  const progress=await page.evaluate(async prefix=>{
    const {modelFor,prepareWeight}=await import('./models.js');
    const controller=new AbortController();
    const bytes=[],events=[];
    const request=window.fetch;
    const chunks=new Uint8Array(prefix);
    window.fetch=()=>new Response(new ReadableStream({
      start(out){for(let i=0;i<3;i++)out.enqueue(chunks.subarray(i*8192,(i+1)*8192));}
    }));
    try {
      await prepareWeight(modelFor('ru'),{
        signal:controller.signal,missing:true,onProgress:data=>events.push(data.loaded),
        headStart:{progress(n){bytes.push(n);if(bytes.length===3)controller.abort();}}
      });
    } catch(error) {
      return {bytes,events,error:error.name};
    } finally {window.fetch=request;}
  },Array.from((await archive(ru)).subarray(0,24576)));
  assert.deepEqual(progress,{bytes:[8192,16384,24576],events:[0],error:'AbortError'});
  assert.equal(await state(page),'missing');

  // Speaker workers join the current speech schedule after file validation.
  // The scheduler should only affect the matching pack.
  const priority=await page.evaluate(async()=>{
    const {modelFor,prepareWeight,loadFiles,forgetWeights}=await import('./models.js');
    const speech=modelFor('ru');
    const data=new Uint8Array(128*1024+1);
    const hash=await crypto.subtle.digest('SHA-256',data);
    const file={name:'voice-test',size:data.length,url:'/local-test',
      sha256:Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')};
    const controller=new AbortController(),{signal}=controller;
    let calls=0,yields=0;
    const request=window.fetch;
    window.fetch=(url,options)=>{
      if (url===speech.url) return new Promise((_,reject)=>
        options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));
      calls++;
      return new Response(new ReadableStream({start(c){
        c.enqueue(data.subarray(0,-1));
        c.enqueue(data.subarray(-1));
        c.close();
      }}));
    };
    try {
      const pending=prepareWeight(speech,{missing:true,signal,
        headStart:{start(){yields++;return Promise.resolve();}}}).catch(e=>e.name);
      const read=async model=>{
        const [copy]=await loadFiles([file],signal,undefined,{speech:model});
        await forgetWeights(file.sha256,file.name);
        return copy.length;
      };
      await read(modelFor('fr'));
      const other=yields;
      const size=await read(speech);
      controller.abort();
      return [calls,other,yields,size,await pending];
    } finally {controller.abort();window.fetch=request;}
  });
  assert.deepEqual(priority,[2,0,1,128*1024+1,'AbortError']);

  // An offline first attempt must fail clearly, and remain retryable.
  await stubSpeakers(page);
  await stubAuxiliary(page,'ru');
  const rank=rankModelFor('ru').url;
  await page.route(ru.url, route => route.abort('internetdisconnected'));
  await prepare.click();
  await page.locator('#problem').waitFor();
  assert.match(await page.locator('#problem').textContent(),/интернет/);
  assert.equal(await state(page),'missing');
  await page.unroute(ru.url);

  // Reject even a same-length archive with a single modified byte.
  const damaged = Buffer.from(await archive(ru));
  damaged[damaged.length-1] ^= 1;
  await page.route(ru.url, route => reply(route, damaged));
  await prepare.click();
  await page.getByText(/Модель повреждена/).waitFor();
  assert.equal(await state(page),'missing');
  await page.unroute(ru.url);

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(ru.url, async route => {await gate; await route.abort().catch(()=>{});});
  await Promise.all([page.waitForRequest(ru.url), prepare.click()]);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  release();
  await page.getByText('Скачать заранее',{exact:true}).waitFor();
  assert.equal(await state(page),'missing');
  await page.unroute(ru.url);

  await stubAppModels(page,ru);
  await prepare.click();
  await page.getByText('Модели в кеше браузера',{exact:true}).waitFor();
  const count = traffic.length;
  assert.deepEqual(traffic.slice().sort(),[...Array(4).fill(ru.url),...voiceUrls,rank].sort());
  const remaining=code=>{
    const size=rankModelFor(code).size;
    return (size/1e6).toLocaleString('ru',{maximumFractionDigits:1})+' МБ';
  };
  await select('uk');
  assert.equal(await state(page,'uk'),'missing','shared speech, separate Ukrainian word list');
  await page.locator('#modelStatus').filter({hasText:remaining('uk')}).waitFor();
  await select('en');
  assert.equal(await state(page,'en'),'missing','shared speech, separate English word list');
  await page.locator('#modelStatus').filter({hasText:remaining('en')}).waitFor();
  assert.equal(await state(page,'fr'),'missing');
  await page.clock.install();
  await page.reload();
  assert.equal(await state(page),'saved');
  // A click during warm-up shares the runtime. Canceling one consumer
  // does not cancel its sibling or fetch the code twice.
  const assets = [];
  page.on('request',req=>{
    if (['worker.js','tinyasr_bg.wasm'].includes(req.url().slice(url.length))) assets.push(req.url());
  });
  const shared = await page.evaluate(async () => {
    const {prepareRuntime} = await import('./resource.js');
    const first = new AbortController();
    const cancelled = prepareRuntime(first.signal).then(()=>'',e=>e.name);
    const second = prepareRuntime();
    first.abort();
    return [await cancelled, (await second).wasm instanceof WebAssembly.Module];
  });
  assert.deepEqual(shared,['AbortError',true]);
  assert.deepEqual(assets.sort(),[url+'tinyasr_bg.wasm',url+'worker.js']);
  // Simulate a previous installation, including an offline migration.
  // Fetch only from a test-local route and recheck the raw digest afterwards.
  await page.route(url+'saved.gz',async route=>reply(route,await archive(ru)));
  const migrated = await page.evaluate(async pack=>{
    const compressed = new Uint8Array(await (await fetch('./saved.gz')).arrayBuffer());
    const db = await new Promise((resolve,reject)=>{
      const request = indexedDB.open('tinyasr-models');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const entry = data => new Promise((resolve,reject)=>{
      const tx = db.transaction('weights',data ? 'readwrite' : 'readonly');
      const store = tx.objectStore('weights');
      const req = data ? store.put(data,pack.gzipSha256) : store.get(pack.gzipSha256);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
    const initial = (await entry()).byteLength;
    await entry(compressed);
    const {loadModel} = await import('./models.js');
    const {check} = await import('./weights.js');
    await loadModel('uk',{cachedOnly:true});
    const saved = await entry();
    await check(saved,pack.size,pack.sha256);
    db.close();
    return [initial, saved.byteLength];
  },ru);
  assert.deepEqual(migrated,[ru.size,ru.size]);
  assert.equal(traffic.length,count);
  await page.locator('#backend').selectOption('cpu');
  await page.evaluate(()=>{
    const post = Worker.prototype.postMessage;
    window.warmed = 0;
    Worker.prototype.postMessage = function(data,...rest) {
      if (data.type==='warmup'||data.type==='voice-model') {
        this.addEventListener('message',({data})=>{
          if (['device','warmed'].includes(data.type)) warmed++;
        },{once:true});
      }
      return post.call(this,data,...rest);
    };
  });
  const warm = async n => {
    await page.locator('#example').focus();
    await page.waitForFunction(n=>warmed===n,n);
    assert.equal(page.workers().length,2);
    assert.equal(traffic.length,count);
    return {closed:Promise.all(page.workers().map(w=>w.waitForEvent('close',{timeout:5000})))};
  };
  const idle = await warm(2);
  await page.clock.fastForward(61000);
  await idle.closed;
  await page.locator('#example').blur();
  const changing = await warm(4);
  await select('uk');
  await changing.closed;
  assert.equal(page.workers().length,0);
  await page.locator('footer summary').click();
  await page.locator('#forget').click();
  await prepare.waitFor();
  assert.equal(await state(page),'missing');
  assert.deepEqual(traffic.slice().sort(),[...Array(4).fill(ru.url),...voiceUrls,rank].sort());

  // Evict a corrupt existing entry, never initialize the worker with it.
  await select('ru');
  await prepare.click();
  await page.getByText('Модели в кеше браузера',{exact:true}).waitFor();
  await page.evaluate(key => new Promise((ok,fail) => {
    const request = indexedDB.open('tinyasr-models');
    request.onsuccess = () => {
      const db=request.result;
      const tx=db.transaction('weights','readwrite');
      tx.objectStore('weights').put(new Uint8Array(16),key);
      tx.oncomplete=()=>{db.close();ok();};
      tx.onabort=()=>fail(tx.error);
    };
  }),ru.gzipSha256);
  await page.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
  await page.locator('#notice').waitFor();
  assert.match(await page.locator('#notice').textContent(),/повреждена/);
  assert.equal(await state(page),'missing');
  assert.deepEqual(traffic.slice(count).sort(),[ru.url,rankModelFor('ru').url].sort());

  // A late reader must see existing progress. Transferring its result to
  // a worker must not detach the other reader's buffer or the saved copy.
  const sharedWeights = await page.evaluate(async () => {
    const {loadFiles, prepareWeight, forgetWeights} = await import('./models.js');
    const sample = new Uint8Array([1,2,3,4]);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',sample));
    const file = {name:'fixture',size:4,sha256:Array.from(hash,b=>b.toString(16).padStart(2,'0')).join(''),
      url:new URL('fixture',location.href).href};
    const half = Promise.withResolvers();
    let stream, attempts = 0;
    const saved = window.fetch;
    window.fetch = (url,options) => {
      if (url !== file.url) return saved(url,options);
      attempts++;
      return new Response(new ReadableStream({start(controller) {
        stream = controller;
        stream.enqueue(sample.subarray(0,2));
      }}));
    };
    try {
      const drag = new AbortController();
      const pending = prepareWeight(file,{signal:drag.signal,onProgress(e) {
        if (e.loaded===2) half.resolve();
      }}).catch(e=>e.name);
      await half.promise;
      const progress = [];
      const read = () => loadFiles([file],new AbortController().signal,e=>progress.push(e.loaded));
      const a = read(), b = read();
      drag.abort();
      stream.enqueue(sample.subarray(2));
      stream.close();
      const [first] = await a;
      structuredClone(first,{transfer:[first.buffer]});
      return [await pending,progress,Array.from((await b)[0]),Array.from((await read())[0]),attempts];
    } finally {
      window.fetch = saved;
      await forgetWeights(file.sha256,file.name);
    }
  });
  assert.deepEqual(sharedWeights,['AbortError',[2,2,4,4],[1,2,3,4],[1,2,3,4],1]);
  await page.close();

  // Dragging across the search field must not start a search download.
  const {page:review, traffic:seen} = await open();
  await stubAppModels(review,ru);
  await stubSearch(review,'ru');
  await review.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
  await waitForResult(review);
  assert.deepEqual(seen.slice().sort(),[ru.url,rank,...voiceUrls].sort());
  const original = await review.locator('#text').textContent();
  await review.evaluate(()=>{
    const drag = new DataTransfer();
    drag.items.add(new File(['local'],'next.wav'));
    document.getElementById('query').dispatchEvent(new DragEvent('dragenter',{dataTransfer:drag,bubbles:true}));
  });
  await review.waitForFunction(async () => {
    const {fileModelState} = await import('./file-models.js');
    return (await fileModelState('ru')).bytes === 0;
  });
  assert.deepEqual(seen.slice().sort(),[ru.url,rank,...voiceUrls].sort());
  assert.equal(await review.locator('#text').textContent(),original);
  await review.close();

  // A failed optional request while the picker is open must not be
  // repeated at file selection. Reconnecting enables a fresh request.
  const {page:picker,traffic:started}=await open();
  await stubAppModels(picker,ru);
  await picker.route(rank,route=>route.abort('internetdisconnected'),{times:1});
  const [chooser]=await Promise.all([picker.waitForEvent('filechooser'),
    picker.waitForEvent('requestfailed',r=>r.url()===rank),picker.locator('#browse').click()]);
  await picker.waitForFunction(async key=>{
    const {cacheState}=await import('./models.js');
    return await cacheState(key)==='saved';
  },ru.gzipSha256);
  await chooser.setFiles('tests/fixtures/ru.wav');
  await waitForResult(picker);
  assert.equal(await picker.locator('#notice').isVisible(),false);
  assert.match(await picker.locator('#text').textContent(),/полчаса/);
  assert.deepEqual(started.slice().sort(),[ru.url,rank,...voiceUrls].sort());
  assert.equal(await state(picker),'missing');
  await picker.locator('#again').click();
  await picker.evaluate(()=>dispatchEvent(new Event('online')));
  await picker.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
  await waitForResult(picker);
  assert.equal(await state(picker),'saved');
  assert.deepEqual(started.slice().sort(),[ru.url,rank,rank,...voiceUrls].sort());
  await picker.close();

  const { page: limited, traffic: limitedTraffic } = await open(true);
  await stubAppModels(limited,ru);
  await stubSearch(limited,'ru');
  await limited.locator('#prepare').click();
  await limited.getByText(/до закрытия страницы/).waitFor();
  assert.equal(await state(limited,'ru'),'session');
  assert.equal(await state(limited,'uk'),'missing');
  await limited.unroute(ru.url);
  for (const link of voiceUrls) await limited.unroute(link);
  await limited.context().setOffline(true);
  await limited.locator('#backend').selectOption('cpu');
  await limited.locator('#audio').setInputFiles('tests/fixtures/ru.wav');
  await limited.locator('#again').waitFor();
  assert.match(await limited.locator('#text').textContent(),/Стоит уделить полчаса/,await limited.locator('#notice').textContent());
  assert.deepEqual(limitedTraffic.sort(),[ru.url,...voiceUrls,rank].sort());
  assert.deepEqual(failures,[]);
  console.log('No eager requests, failed download, cancellation, both corruption checks, shared cache, removal, and session-only storage passed.');
} finally {
  await browser.close();
  server.close();
}
