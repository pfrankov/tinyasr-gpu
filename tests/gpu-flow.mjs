// Real GPU, weights and recording. Delay the initialization fences, then
// repeat with smaller advertised limits. Never start playback.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { processingRate } from '../web/export.js';
import { ruDemo, stubAppModels, spec, waitForResult } from './pinned.mjs';
import { silentMedia } from './silent.mjs';

const {server,url}=await serve();
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
const source=await readFile('dist/worker.js','utf8');
const delay=350;

// The devices and fixed shader modules do not depend on checkpoint bytes.
// Keep all model responses pending and cancel while the page waits for them.
async function prepareDuringDownload() {
  const page = await browser.newPage({locale:'ru-RU'});
  const errors = [], gate = Promise.withResolvers();
  page.on('pageerror',error=>errors.push(error.message));
  try {
    await page.route(/^https:\/\//,async route=>{
      await gate.promise;
      await route.abort().catch(()=>{});
    });
    await page.route(url+'worker.js',route=>route.fulfill({
      contentType:'text/javascript',
      body:`{
        const channel = new BroadcastChannel('compiled');
        const compile = GPUDevice.prototype.createShaderModule;
        GPUDevice.prototype.createShaderModule = function(descriptor) {
          const shader = compile.call(this,descriptor);
          channel.postMessage(descriptor.label);
          return shader;
        };
      }\n`+source
    }));
    await page.goto(url);
    await page.evaluate(()=>{
      window.compiled = [];
      window.programs = new BroadcastChannel('compiled');
      programs.onmessage = ({data})=>compiled.push(data);
    });
    const [picker] = await Promise.all([page.waitForEvent('filechooser'),page.locator('#browse').click()]);
    await picker.setFiles('tests/fixtures/ru.wav');
    await page.waitForFunction(()=>compiled.includes('TinyASR encoder') && compiled.includes('Speaker analysis'));
    assert.equal(await page.locator('#text p').count(),0);
    assert.ok(await page.locator('#transfer').isVisible());
    const closed = page.workers().map(worker=>worker.waitForEvent('close',{timeout:5000}));
    await page.locator('#home').click();
    await Promise.all(closed);
    assert.equal(page.workers().length,0);
    assert.deepEqual(errors,[]);
    console.log('Speech and speaker shaders started before either model arrived and released on Home.');
  } finally {
    gate.resolve();
    await page.unrouteAll({behavior:'wait'});
    await page.close();
  }
}

function limitDevice() {
  Object.defineProperties(navigator,{
    hardwareConcurrency:{value:4},
    deviceMemory:{value:4}
  });
  const request=GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice=function(descriptor) {
    descriptor.requiredFeatures=[...descriptor.requiredFeatures].filter(f=>f!=='timestamp-query');
    descriptor.requiredLimits.maxStorageBufferBindingSize=128*1024*1024;
    return request.call(this,descriptor);
  };
}

async function verify(limited) {
  const page=await browser.newPage({locale:'ru-RU',reducedMotion:'reduce'});
  const faults=[];
  page.on('pageerror',e=>faults.push(e.message));
  await page.addInitScript(silentMedia);
  await stubAppModels(page,spec('ru'));
  await page.route(url+'worker.js',route=>route.fulfill({
    contentType:'text/javascript',
    body:`{
      ${limited ? '('+limitDevice.toString()+')()' : ''};
      const finish=GPUQueue.prototype.onSubmittedWorkDone;
      GPUQueue.prototype.onSubmittedWorkDone=async function(){
        await finish.call(this);
        await new Promise(resolve=>setTimeout(resolve,${delay}));
      };
    }\n`+source
  }));
  await page.goto(url);
  await page.evaluate(async()=>{
    const {Transcriber}=await import('./transcriber.js');
    const run=Transcriber.prototype.transcribe;
    Transcriber.prototype.transcribe=async function(file,opts) {
      const events=[];
      const result=await run.call(this,file,{...opts,onProgress(e){
        opts.onProgress(e);
        if(e.type==='segment') events.push({end:e.end,processed:e.processedSeconds,
          time:e.computeMs,rate:document.querySelector('#factor').textContent});
      }});
      const {backend,duration,computeMs,elapsedMs,totalMs}=result;
      const bytes=new TextEncoder().encode(JSON.stringify(result.segments));
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
      window.measurement={events,backend,duration,computeMs,elapsedMs,totalMs,digest};
      return result;
    };
  });
  await page.locator('#example').click();
  await waitForResult(page, {timeout:180000});
  const log=await page.evaluate(()=>window.measurement);
  assert.ok(log,await page.locator('#notice').textContent());
  assert.ok(await page.locator('#notice').isHidden(),await page.locator('#notice').textContent());
  assert.equal(log.backend,'WebGPU');
  assert.equal(log.duration,3600);
  assert.equal(log.events.length,ruDemo.rows);
  assert.ok(log.totalMs-log.elapsedMs>=2*delay-5);
  assert.ok(log.computeMs>0 && log.computeMs<=log.elapsedMs+1);
  assert.equal(log.events[0].processed,log.events[0].end);
  assert.equal(log.events[1].processed,log.events[8].end);
  assert.ok(log.events[9].processed>log.events[8].processed);
  assert.equal(log.events.at(-1).time,log.computeMs);
  assert.equal(log.events.at(-1).processed,log.duration);
  let rate='',time=0,processed=0,batches=0;
  for(const [i,e] of log.events.entries()) {
    assert.ok(e.processed>=e.end && e.processed<=log.duration);
    assert.ok(e.time>=time && e.processed>=processed);
    if(e.time===time) assert.equal(e.processed,processed);
    else {
      batches++;
      assert.equal(processed,log.events[i-1]?.end ?? 0);
    }
    if(e.rate!==rate) {
      assert.equal(e.rate,processingRate(e.processed,e.time,'ru'));
      assert.equal(e.end,e.processed);
    }
    ({rate,time,processed}=e);
  }
  assert.ok(batches>1 && batches<log.events.length/2);
  if(limited) assert.equal(batches,2+Math.ceil((log.events.length-9)/16));
  assert.equal(await page.locator('#factor').textContent(),processingRate(log.duration,log.computeMs,'ru'));
  if (!limited) {
    await page.locator('#again').click();
    await page.evaluate(()=>{window.measurement=null;});
    await page.locator('#example').click();
    await waitForResult(page,{timeout:180000});
    const warm=await page.evaluate(()=>window.measurement);
    assert.equal(warm.backend,'WebGPU');
    assert.deepEqual(warm.digest,log.digest,'Reusing the GPU decoder changed the timed transcript');
    assert.equal(warm.events[0].processed,warm.events[0].end);
    assert.equal(warm.events[1].processed,warm.events[8].end);
  }
  assert.deepEqual(faults,[]);
  console.log('Hour on WebGPU, batched progress, setup fences and displayed multiplier passed',batches);
  await page.close();
  return log.digest;
}

try {
  await prepareDuringDownload();
  const digest=await verify(false);
  assert.deepEqual(await verify(true),digest,'Device limits changed the transcript or timing');
} finally {
  await browser.close();
  server.close();
}
