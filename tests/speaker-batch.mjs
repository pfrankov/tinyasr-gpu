// Compare real WebGPU with and without optional timestamp queries on
// distinct windows, including 1–3 leftover lanes. Use a fresh device for
// each probe so the first full group always exercises calibration.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { voiceModels } from '../web/voice-models.js';
import { voiceWeights, reply } from './pinned.mjs';

const {server,url} = await serve();
const browser = await (process.env.BROWSER === 'webkit' ? webkit.launch() :
  chromium.launch({channel:process.env.CHROME_CHANNEL, args:['--mute-audio']}));
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(url+'probe',r=>r.fulfill({body:'<!doctype html>',contentType:'text/html'}));
  for (const spec of voiceModels) {
    const bytes = await voiceWeights(spec);
    await page.route(url+spec.name,route=>reply(route,bytes));
  }
  await page.goto(url+'probe');
  const runs = await page.evaluate(async names=>{
    const {default:init,AudioFile,SpeakerEngine} = await import('./tinyasr.js');
    await init();
    const get = async name=>new Uint8Array(await (await fetch(name)).arrayBuffer());
    const [seg,voice,file] = await Promise.all([...names,'example-en.opus'].map(get));
    const reader = await AudioFile.open({read:async (a,b)=>file.subarray(a,b)},file.length);
    const pcm = new Float32Array(16*160000);
    for (let start=0;start<pcm.length;) {
      const chunk = await reader.next_pcm();
      pcm.set(chunk.subarray(0,pcm.length-start),start);
      start += chunk.length;
    }
    reader.free();
    const request = GPUAdapter.prototype.requestDevice;
    const set = GPUComputePassEncoder.prototype.setPipeline;
    let device, enable, grouped;
    GPUAdapter.prototype.requestDevice = async function(options) {
      if (!enable) options.requiredFeatures = [...options.requiredFeatures].filter(f=>f!=='timestamp-query');
      device = await request.call(this,options);
      return device;
    };
    GPUComputePassEncoder.prototype.setPipeline = function(p) {
      if (p.label==='recurrent4') grouped++;
      return set.call(this,p);
    };
    const digest = async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
    const runs = [];
    for (const count of [13,14,15,16]) {
      const samples = pcm.slice(0,count*160000);
      samples.fill(0,samples.length-4200);
      for (enable of [false,true]) {
        grouped = 0;
        const engine = await SpeakerEngine.load(seg,voice,'webgpu');
        try {
          const result = await engine.analyze(samples,155800);
          const activity = result.take_activity(), support = result.take_support();
          const vectors = result.into_vectors();
          runs.push({count,enable,grouped,capacity:engine.capacity,
            timestamps:device.features.has('timestamp-query'), active:support.some(Boolean),
            hashes:await Promise.all([activity,support,vectors].map(digest))});
        } finally {
          engine.free();
          device.destroy();
        }
      }
    }
    return runs;
  },voiceModels.map(f=>f.name));
  for (let i=0;i<runs.length;i+=2) {
    const [single,probe] = runs.slice(i,i+2);
    assert.equal(single.grouped,0);
    assert.ok(single.active);
    assert.deepEqual(probe.hashes,single.hashes,`speaker batch ${single.count}`);
    assert.equal(probe.grouped>0,probe.timestamps && probe.capacity>=12);
  }
  assert.deepEqual(errors,[]);
  console.log(browser.version(),'speaker batch sizes 13–16 match, grouped probes',runs.filter(r=>r.grouped).length);
} finally {
  await browser.close();
  server.close();
}
