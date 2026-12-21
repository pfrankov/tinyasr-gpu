// Permission, navigation and resource ownership. Only the device boundary
// is synthetic. Run this without using a physical microphone or any weights.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {serve} from '../scripts/serve.mjs';
import {spec, voiceUrls} from './pinned.mjs';
import {searchModelFor} from '../web/search-models.js';
import {rankModelFor} from '../web/rank-models.js';

export async function checkMicrophone(browser,url) {
  const p=await browser.newPage({locale:'en-US',viewport:{width:320,height:568},reducedMotion:'no-preference'});
  p.setDefaultTimeout(10000);
  const expected=[spec('en').url,...voiceUrls,...searchModelFor('en').files.map(f=>f.url),rankModelFor('en').url].sort();
  const requests=[],errors=[];
  // A slow WASM download must not delay any of the model requests once
  // permission is granted. The standalone HTML already embeds the runtime.
  const runtime=Promise.withResolvers();
  if (url.startsWith('http')) await p.route(new URL('./tinyasr_bg.wasm',url).href,async route=>{
    await runtime.promise;
    await route.continue();
  },{times:1});
  p.on('pageerror',e=>errors.push(e.message));
  const pendingModels=Promise.withResolvers();
  await p.route('https://**/*',async r=>{
    requests.push(r.request().url());
    await pendingModels.promise;
    await r.abort('internetdisconnected').catch(()=>{});
  });
  await p.addInitScript(()=>{
    const send=window.fetch;
    window.modelSignals=[];
    window.fetch=(url,options)=>{
      if (String(url).startsWith('https://')) modelSignals.push(options.signal);
      return send(url,options);
    };
    const paint=CanvasRenderingContext2D.prototype.putImageData;
    window.draws=0;
    CanvasRenderingContext2D.prototype.putImageData=function(...args){
      if (this.canvas.id==='lights') window.draws++;
      return paint.apply(this,args);
    };
    const Native=AudioContext;
    window.contexts=[];
    window.AudioContext=class extends Native {
      constructor(...args){super(...args);contexts.push(this);}
    };
    window.prompts=[];
    const getUserMedia=constraints=>{
      const gate=Promise.withResolvers();
      prompts.push({constraints,gate});
      return gate.promise;
    };
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia},configurable:true});
    window.grant=()=>{
      const request=prompts.at(-1);
      const device=new Native();
      const generator=device.createOscillator();
      const sink=device.createMediaStreamDestination();
      generator.connect(sink);
      generator.start();
      request.device=device;
      request.track=sink.stream.getAudioTracks()[0];
      request.gate.resolve(sink.stream);
    };
  });
  const el=id=>p.locator('#'+id);
  const start=()=>el('record').click();
  const pending=()=>el('cancelRecording').waitFor();
  const idle=async id=>{
    await el('record').waitFor();
    await p.waitForFunction(()=>contexts.every(c=>c.state==='closed'));
    assert.ok(await el('language').isEnabled() && await el('backend').isEnabled());
    assert.equal(await p.evaluate(()=>document.activeElement.id),id);
    assert.ok(await el('result').isHidden());
  };
  await p.goto(url);
  await el('record').focus();
  await p.waitForFunction(()=>draws>1);
  assert.deepEqual(await p.evaluate(()=>prompts),[]);
  await start();await pending();
  await el('cancelRecording').click();
  await idle('record');
  await p.evaluate(()=>grant());
  await p.waitForFunction(()=>prompts.at(-1).track.readyState==='ended');
  await start();
  await p.evaluate(()=>prompts.at(-1).gate.reject(new DOMException('blocked','NotAllowedError')));
  await idle('record');
  assert.match(await el('problem').innerText(),/microphone access/i);
  await start();await pending();
  await el('home').click();
  await idle('browse');
  await p.evaluate(()=>grant());
  await p.waitForFunction(()=>prompts.at(-1).track.readyState==='ended');
  assert.deepEqual(requests,[]);
  // Permission can outlive a running audio context or a usable input.
  for (const reason of ['suspended','muted']) {
    await start();
    await p.waitForFunction(()=>contexts.at(-1).state==='running');
    await p.evaluate(async reason=>{
      if (reason==='suspended') await contexts.at(-1).suspend();
      grant();
      if (reason==='muted') Object.defineProperty(prompts.at(-1).track,'muted',{value:true});
    },reason);
    await el('problem').waitFor({timeout:3500});
    await idle('record');
    assert.equal(await p.evaluate(()=>prompts.at(-1).track.readyState),'ended');
  }
  assert.deepEqual(requests,[]);
  await start();
  await p.evaluate(()=>grant());
  await p.evaluate(()=>{
    const wave=document.getElementById('recordWave');
    let last;
    window.duplicateDraws=0;
    new MutationObserver(()=>{
      const path=wave.getAttribute('d');
      if (path===last) window.duplicateDraws++;
      last=path;
    }).observe(wave,{attributes:true,attributeFilter:['d']});
  });
  await el('finishRecording').waitFor();
  assert.ok(await el('language').isDisabled() && await el('backend').isDisabled());
  await el('recordTime').filter({hasText:'00:01'}).waitFor();
  const initialDraws=await p.evaluate(()=>draws);
  runtime.resolve();
  assert.deepEqual(requests.slice().sort(),expected);
  assert.equal(await p.evaluate(()=>modelSignals.filter(signal=>!signal.aborted).length),expected.length);
  await el('pauseRecording').click({timeout:1500});
  assert.equal(await el('recordStatus').innerText(),'Paused');
  assert.equal(await p.evaluate(()=>prompts.at(-1).track.enabled),false);
  const time=await el('recordTime').textContent();
  // Keep the device running through an entire change of second.
  const until=await p.evaluate(()=>prompts.at(-1).device.currentTime+1.25);
  await p.waitForFunction(t=>prompts.at(-1).device.currentTime>=t,until);
  assert.equal(await el('recordTime').textContent(),time);
  assert.equal(await p.evaluate(()=>draws),initialDraws,'background animation continued while capturing');
  await el('pauseRecording').click();
  assert.equal(await p.evaluate(()=>prompts.at(-1).track.enabled),true);
  await el('recordTime').filter({hasText:'00:02'}).waitFor();
  // Only the display goes idle when leaving the tab. Use the audio
  // clock so a stalled or paused recorder cannot satisfy the assertion.
  const background=await p.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    return {time:document.getElementById('recordTime').textContent,
      until:prompts.at(-1).device.currentTime+1.3};
  });
  await p.waitForFunction(t=>prompts.at(-1).device.currentTime>=t,background.until);
  assert.equal(await el('recordTime').textContent(),background.time);
  await p.evaluate(()=>{
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.notEqual(await el('recordTime').textContent(),background.time,'hidden audio was lost');
  assert.equal(await p.evaluate(()=>prompts.at(-1).track.enabled),true);
  // After the 40 bars fill with the same tone, only the clock should change.
  await el('recordTime').filter({hasText:'00:10'}).waitFor();
  assert.equal(await p.evaluate(()=>duplicateDraws),0,'redrew an identical microphone meter');
  await p.setViewportSize({width:670,height:355});
  for(const id of ['localPromise','finishRecording','recordTime','pauseRecording','cancelRecording']) {
    const {y,height}=await el(id).boundingBox();
    assert.ok(y>=0 && y+height<=355,id+' clipped in landscape');
  }
  await p.setViewportSize({width:320,height:568});
  await p.locator('header').drop({files:'tests/fixtures/ru.wav'});
  assert.ok(await el('recorder').isVisible() && await el('result').isHidden());
  const dialog=p.waitForEvent('dialog',{timeout:3500});
  const reload=p.reload({waitUntil:'commit',timeout:5000}).then(()=>true,()=>false);
  const warning=await dialog;
  assert.equal(warning.type(),'beforeunload');
  await warning.dismiss();
  assert.equal(await reload,false);
  assert.equal(await p.evaluate(()=>prompts.at(-1).track.readyState),'live');
  await el('cancelRecording').click();
  await idle('record');
  await p.waitForFunction(()=>modelSignals.every(signal=>signal.aborted),null,{timeout:3000});
  pendingModels.resolve();
  assert.equal(await p.evaluate(()=>prompts.at(-1).track.readyState),'ended');
  await p.waitForFunction(n=>draws>n+1,await p.evaluate(()=>draws));
  assert.ok(await el('problem').isHidden());
  await start();await p.evaluate(()=>grant());
  await el('finishRecording').waitFor();
  await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await idle('record');
  await start();
  await p.evaluate(()=>prompts.at(-1).gate.reject(new DOMException('absent','NotFoundError')));
  await idle('record');
  assert.match(await el('problem').innerText(),/connect a microphone/i);
  // Even if both the audio processor and the model download fail, the
  // original speech up to the interruption should be retrievable.
  for (const failure of ['processorerror','ended','suspend','mute','paused-mute']) {
    await start();
    await p.evaluate(()=>grant());
    await el('recordTime').filter({hasText:'00:01'}).waitFor();
    if (failure==='paused-mute') await el('pauseRecording').click();
    await p.evaluate(failure=>{
      if (failure==='processorerror') {
        // Fail the next audio transfer inside this take's isolated worklet.
        // Let the browser emit its native processor error event.
        const fault="MessagePort.prototype.postMessage=()=>{throw Error('Audio transfer failed')}";
        return contexts.at(-1).audioWorklet.addModule('data:text/javascript,'+encodeURIComponent(fault));
      }
      if (failure==='suspend') return contexts.at(-1).suspend();
      if (failure==='paused-mute') {
        Object.defineProperty(prompts.at(-1).track,'muted',{value:true});
        prompts.at(-1).track.dispatchEvent(new Event('mute'));
        return;
      }
      prompts.at(-1).track.dispatchEvent(new Event(failure));
    },failure);
    if (failure==='paused-mute') await el('pauseRecording').click();
    await el('saveRecording').waitFor({timeout:3500}).catch(error=>{
      throw Error('Could not recover audio after '+failure,{cause:error});
    });
    await p.waitForFunction(()=>contexts.every(c=>c.state==='closed'));
    assert.equal(await p.evaluate(()=>prompts.at(-1).track.readyState),'ended');
    const [file]=await Promise.all([p.waitForEvent('download'),el('saveRecording').click()]);
    const data=await readFile(await file.path());
    assert.ok(data.length>=32044 && data.length<96044);
    assert.equal(data.readUInt32LE(40),data.length-44);
    await el('notice').waitFor();
    await el('home').click();
    await idle('browse');
    assert.ok(await el('saveRecording').isHidden());
  }
  assert.ok(await p.evaluate(()=>prompts.every(({track})=>!track || track.readyState==='ended')));
  // Stop on the very first opportunity, before the ASR minimum of 160 ms.
  await start();
  await p.evaluate(()=>{
    const finish=document.getElementById('finishRecording');
    const observer=new MutationObserver(()=>{
      if (!finish.hidden) {
        observer.disconnect();
        finish.click();
      }
    });
    observer.observe(finish,{attributes:true,attributeFilter:['hidden']});
    grant();
  });
  await idle('record');
  assert.match(await el('problem').innerText(),/too short/i);
  assert.equal(await p.evaluate(()=>prompts.at(-1).track.readyState),'ended');
  assert.ok(await p.evaluate(()=>prompts.every(({constraints:c})=>c.audio && !c.video)));
  await p.evaluate(()=>Promise.all(prompts.map(({device})=>device?.close())));
  await p.evaluate(()=>Object.defineProperty(navigator,'mediaDevices',{value:undefined}));
  await start();
  await idle('record');
  assert.match(await el('problem').innerText(),/HTTPS/);
  assert.ok(await el('browse').isEnabled());
  p.on('dialog',async d=>{errors.push(d.type());await d.accept();});
  await p.reload();
  await el('record').waitFor();
  assert.deepEqual(errors,[]);
  await p.close();
  console.log(browser.version(),'permission, pause, preload, release, interrupted takes, short input and unavailable mic passed');
}

if (import.meta.url===pathToFileURL(process.argv[1]).href) {
  const site=process.argv.includes('--standalone') ? {url:pathToFileURL(resolve('target/instant-voice-to-text.html')).href}
    : await serve(0,{prefix:'/tinyasr-gpu/'});
  let browser;
  try {
    browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,
      args:['--mute-audio','--use-fake-device-for-media-stream']});
    await checkMicrophone(browser,site.url);
  } finally {
    await browser?.close();
    site.server?.close();
  }
}
