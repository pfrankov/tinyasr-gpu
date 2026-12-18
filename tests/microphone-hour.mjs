// Feed a complete hour through the real capture worklet without waiting an
// hour. OfflineAudioContext replaces the device clock and the microphone.
// Keep real-time permission, pause and stop tests in microphone*.mjs.
import {chromium} from 'playwright';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {serve} from '../scripts/serve.mjs';
import {stubAppModels, spec, stubSearch, waitForResult} from './pinned.mjs';

const live=process.argv.includes('--public');
const site=live?{url:'https://pfrankov.github.io/tinyasr-gpu/'}:await serve(0,{prefix:'/tinyasr-gpu/'});
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,
  args:['--mute-audio','--use-fake-device-for-media-stream']});
const work=await mkdtemp(join(tmpdir(),'tinyasr-microphone-'));
try {
  const p=await browser.newPage({locale:'en-US',acceptDownloads:true});
  p.setDefaultTimeout(90000);
  const errors=[];
  const el=id=>p.locator('#'+id);
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(r.method()!=='GET'||r.postData()) errors.push(r.method());});
  if (!live) {
    await stubAppModels(p,spec('en'));
    await stubSearch(p,'en');
  }
  await p.goto(site.url);
  // Compare the two inputs with the same vocabulary.
  await el('openDictionary').click();
  await el('rememberHistory').uncheck();
  await el('saveDictionary').click();
  await p.evaluate(async()=>{
    const context=new OfflineAudioContext(1,3600*16000,16000);
    const raw=await (await fetch('./example-en.opus')).arrayBuffer();
    const source=context.createBufferSource();
    source.buffer=await context.decodeAudioData(raw);
    if (source.buffer.duration<3599.99) throw Error('Incomplete sample');
    source.start();
    const track={readyState:'live',stop(){this.readyState='ended';}};
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({
      getAudioTracks:()=>[track],getTracks:()=>[track]
    })}});
    window.AudioContext=class { constructor(){return context;} };
    // Report the virtual clock as ready while the graph is being wired.
    // Restore Web Audio's native state before processing any samples.
    context.resume=async()=>Object.defineProperty(context,'state',{value:'running',configurable:true});
    context.close=()=>Promise.resolve();
    context.createMediaStreamSource=()=>source;
    window.runHour=async()=>{
      delete context.state;
      await context.startRendering();
    };
  });
  await el('record').click();
  await el('finishRecording').waitFor();
  await p.evaluate(()=>window.runHour());
  await el('recordTime').filter({hasText:'01:00:00'}).waitFor();
  await el('finishRecording').click();
  async function result(){
    await waitForResult(p,{timeout:240000});
    await el('improve').waitFor();
    assert.ok(await el('notice').isHidden(),await el('notice').textContent());
    assert.equal(await el('player').evaluate(m=>m.duration),3600);
    assert.match(await el('manageSpeakers').innerText(),/2 speakers/i);
    const [file]=await Promise.all([p.waitForEvent('download'),el('save').click()]);
    const text=await readFile(await file.path(),'utf8');
    assert.match(text,/wonderful night/i);
    assert.match(text,/\[59:\d\d\]/);
    assert.ok(text.includes('Speaker 1') && text.includes('Speaker 2'));
    return createHash('sha256').update(text).digest('hex');
  }
  const first=await result();
  const [wave]=await Promise.all([p.waitForEvent('download'),el('saveRecording').click()]);
  const path=join(work,'recorded.wav');
  await wave.saveAs(path);
  assert.equal((await stat(path)).size,115200044);
  await el('query').fill('wonderful night');
  await p.locator('#text mark.current').waitFor();
  await el('again').click();
  await el('audio').setInputFiles(path);
  assert.equal(await result(),first,'Words, timestamps or speaker labels changed on file upload');
  assert.deepEqual(errors,[]);
  console.log(browser.version(),'1h offline audio clock → 115200044 bytes, 2 speakers, identical TXT on upload',first);
}finally{
  await browser.close();
  site.server?.close();
  await rm(work,{recursive:true,force:true});
}
