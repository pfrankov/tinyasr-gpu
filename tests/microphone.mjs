// Exercise the real capture, decoder, and player with a known WAV instead of
// the machine's microphone. Public checks fetch the actual deployed models.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,firefox,webkit} from 'playwright';
import {serve} from '../scripts/serve.mjs';
import {spec, stubAppModels, stubSearch, waitForResult} from './pinned.mjs';

const live=process.argv.includes('--public');
const standalone=process.argv.includes('--standalone');
const long=process.argv.includes('--long');
const retry=!live && process.argv.includes('--retry');
const site=live ? {url:'https://pfrankov.github.io/tinyasr-gpu/'} : standalone
  ? {url:pathToFileURL(resolve('target/instant-voice-to-text.html')).href}
  : await serve(0,{prefix:'/tinyasr-gpu/'});
const wav=resolve('tests/fixtures/ru.wav');
const kind=({chromium,firefox,webkit})[process.env.BROWSER||'chromium'];
const browser=await kind.launch(kind===chromium?{channel:process.env.CHROME_CHANNEL,args:[
  '--mute-audio','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
  '--use-file-for-fake-audio-capture='+wav+(long?'':'%noloop')
]}:{});
try {
  const p=await browser.newPage({locale:'ru-RU',acceptDownloads:true});
  const el=id=>p.locator('#'+id);
  const errors=[],weights=[];
  p.on('pageerror',error=>errors.push(error.message));
  p.on('request',request=>{
    if (request.method()!=='GET' || request.postData()) errors.push(request.method());
    if (request.url()===spec('ru').url) weights.push(request.url());
  });
  if (!live) {
    await stubAppModels(p,spec('ru'));
    await stubSearch(p,'ru');
    if (retry) await p.route(spec('ru').url,r=>r.abort('internetdisconnected'),{times:1});
  }
  await p.addInitScript(({encoded,loop})=>{
    const devices=navigator.mediaDevices;
    // Firefox and WebKit receive the same clip through a 48 kHz Web
    // Audio stream. Only Chromium supports a file-backed fake device.
    const request=encoded ? async()=>{
      const device=window.testDevice=new AudioContext({sampleRate:48000});
      const source=device.createBufferSource();
      source.loop=loop;
      const output=device.createMediaStreamDestination();
      source.connect(output);
      source.buffer=await device.decodeAudioData(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)).buffer);
      source.start(device.currentTime+.15);
      return output.stream;
    } : devices.getUserMedia.bind(devices);
    window.inputs=[];
    const getUserMedia=async constraints=>{
      const stream=await request(constraints);
      window.inputs.push(...stream.getTracks());
      return stream;
    };
    // In WebKit a later access can return a new MediaDevices wrapper.
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia}});
    window.testInput=getUserMedia;
  },{encoded:kind===chromium?null:(await readFile(wav)).toString('base64'),loop:long});
  await p.goto(site.url);
  await el('browse').waitFor();
  assert.ok(await p.evaluate(()=>navigator.mediaDevices.getUserMedia===window.testInput));
  assert.deepEqual(await p.evaluate(()=>window.inputs.length),0);
  assert.deepEqual(weights,[]);
  await el('openDictionary').click();
  await el('dictionaryTerms').fill('тридцать минут | полчаса');
  await el('saveDictionary').click();
  if (process.env.CPU) await el('backend').selectOption('cpu');
  await el('record').click({timeout:4000});
  const seconds=long?300:6;
  const until=target=>p.waitForFunction(target=>{
    const time=document.getElementById('recordTime').textContent;
    return time.split(':').reduce((n,s)=>n*60+Number(s),0)>=target;
  },target,{polling:100,timeout:target*1200+12000});
  await el('finishRecording').waitFor({timeout:10000});
  const started=Date.now();
  if (long) {
    await until(75);
    assert.ok(p.workers().length>=3,'speech and speaker engines must remain active while recording');
    await p.context().setOffline(true);
    console.log('Live speech active. Continuing offline.');
  }
  await until(seconds);
  const elapsed=(Date.now()-started)/1000;
  // The public cold download can outlast the sample. Pause rather than
  // adding silence to the WAV while waiting for the first words.
  if (live && !long) await el('pauseRecording').click();
  if (retry) {
    assert.match(await el('liveStatus').innerText(),/повторим загрузку/i);
    assert.equal(await el('liveText').innerText(),'');
    assert.equal(weights.length,1);
  } else {
    await p.waitForFunction(()=>/[а-яё]{3}/i.test(document.getElementById('liveText')?.textContent),
      null,{timeout:live?60000:8000});
    assert.ok(await el('liveText').isVisible());
  }
  assert.equal(await p.locator('#liveText [data-speaker]').count(),0);
  assert.ok(await el('liveSpeakerCount').isHidden());
  assert.ok(await el('result').isHidden());
  assert.deepEqual(await p.evaluate(()=>window.inputs.map(t=>[t.kind,t.readyState])),[['audio','live']]);
  await el('finishRecording').click();
  await el('result').waitFor();
  assert.deepEqual(await p.evaluate(()=>window.inputs.map(t=>t.readyState)),['ended']);
  await p.evaluate(()=>window.testDevice?.close());
  p.setDefaultTimeout(130000);
  await waitForResult(p);
  await el('improve').waitFor();
  assert.ok(await el('notice').isHidden(),await el('notice').textContent());
  const filename=await el('filename').getAttribute('title');
  assert.match(filename,/^Запись \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.wav$/);
  assert.match(await el('filename').innerText(),/^Запись · \d\d:\d\d$/);
  await p.setViewportSize({width:320,height:568});
  assert.equal(await el('filename').innerText(),'Запись');
  assert.ok(await el('saveRecording').isVisible());
  assert.ok(await el('wer').isHidden());
  assert.ok(await el('modelComparison').isHidden());
  assert.ok(await el('filename').evaluate(e=>e.clientWidth>=e.scrollWidth));
  await p.setViewportSize({width:1280,height:720});
  assert.match(await el('text').textContent(),/уделить полчаса и прогуляться/i);
  const transcript=await el('text').textContent();
  assert.ok(await el('manageSpeakers').isHidden());
  const duration=await el('player').evaluate(a=>a.duration);
  assert.ok(duration>=seconds && duration<seconds+2,String(duration));
  assert.ok(Math.abs(duration-elapsed)<2,JSON.stringify({duration,elapsed}));
  const [wavDownload]=await Promise.all([p.waitForEvent('download'),el('saveRecording').click({timeout:2500})]);
  assert.equal(wavDownload.suggestedFilename(),filename);
  const recorded=await readFile(await wavDownload.path());
  assert.equal(recorded.toString('ascii',0,4),'RIFF');
  assert.equal(recorded.readUInt16LE(22),1);
  assert.equal(recorded.readUInt32LE(24),16000);
  assert.equal(recorded.readUInt16LE(34),16);
  assert.equal(recorded.readUInt32LE(40),recorded.length-44);
  assert.ok(Math.abs((recorded.length-44)/32000-duration)<.002);
  await el('play').click();
  await p.waitForFunction(()=>document.getElementById('player').currentTime>.12);
  await el('play').click();
  await p.locator('#text i').filter({hasText:/^полчаса$/}).first().click();
  await p.locator('#wordDialog[open] #wordChoices[aria-busy=false]').waitFor({state:'attached',timeout:12000});
  assert.equal(await el('wordValue').inputValue(),'тридцать минут');
  await p.keyboard.press('Escape');
  await el('query').fill('полчаса');
  assert.equal(await p.locator('#text mark.current').innerText(),'полчаса');
  const [download]=await Promise.all([p.waitForEvent('download'),el('save').click()]);
  assert.equal(download.suggestedFilename(),filename.replace(/\.wav$/,'.txt'));
  assert.match(await readFile(await download.path(),'utf8'),/^\[00:00\].*уделить полчаса/i);
  const soundtrack=await el('player').evaluate(a=>a.src);
  await el('improve').evaluate(button=>{
    button.click();
    if (document.getElementById('stop').hidden || document.getElementById('progress').hidden ||
        !document.getElementById('result').classList.contains('processing')) throw Error('Missing recording progress');
  });
  await p.locator('#improve[data-mode=undo]').waitFor();
  assert.equal(await el('phase').textContent(),'Улучшено');
  assert.equal(await el('player').evaluate(a=>a.src),soundtrack);
  assert.ok(await el('stop').isHidden() && await el('progress').isHidden());
  const [after]=await Promise.all([p.waitForEvent('download'),el('saveRecording').click()]);
  assert.ok(recorded.equals(await readFile(await after.path())),'Improvement changed the microphone WAV');
  assert.match(await el('text').textContent(),/прогуляться/i);
  await el('again').click();
  await el('audio').setInputFiles({name:'uploaded.wav',mimeType:'audio/wav',buffer:recorded});
  await waitForResult(p);
  assert.equal(await el('text').textContent(),transcript);
  assert.ok(await el('saveRecording').isHidden());
  if (process.env.CPU) assert.match(await el('engine').innerText(),/^CPU/);
  if (process.env.REQUIRE_WEBGPU) assert.equal(await el('engine').innerText(),'WebGPU');
  assert.deepEqual(errors,[]);
  assert.equal(weights.length,retry?2:1);
  console.log(browser.version(),await el('engine').textContent(),duration,'mic → WAV, upload parity, playback, search, TXT and beam 5 passed');
} finally {
  await browser.close();
  site.server?.close();
}
