// Feed a complete hour through the real capture worklet without waiting an
// hour. OfflineAudioContext replaces the device clock and the microphone.
// Use --realtime for a full hour on Chrome's file-backed microphone.
import {chromium} from 'playwright';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {serve} from '../scripts/serve.mjs';
import {stubAppModels, spec, stubSearch, waitForResult} from './pinned.mjs';

const live=process.argv.includes('--public');
const realtime=process.argv.includes('--realtime');
const work=await mkdtemp(join(tmpdir(),'tinyasr-microphone-'));
let browser,site;
try {
  site=live?{url:'https://pfrankov.github.io/tinyasr-gpu/'}:await serve(0,{prefix:'/tinyasr-gpu/'});
  const args=['--mute-audio','--use-fake-device-for-media-stream'];
  if (realtime) {
    const input=join(work,'hour.wav');
    execFileSync('ffmpeg',['-nostdin','-v','error','-i','web/example-en.opus','-ac','1',
      '-ar','16000','-c:a','pcm_s16le',input],{timeout:90000});
    args.push('--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+input+'%noloop');
  }
  browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args});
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
  if (!realtime) await p.evaluate(async()=>{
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
  await p.evaluate(()=>{
    const el=id=>document.getElementById(id);
    const marks=window.captureMarks={voices:[]};
    new MutationObserver(()=>{
      const voices=el('liveSpeakerCount').innerText;
      if (marks.voices.at(-1)?.voices!==voices && !marks.stop)
        marks.voices.push({voices,at:el('recordTime').textContent});
    }).observe(el('liveSpeakerCount'),{childList:true});
    el('finishRecording').addEventListener('click',()=>{marks.stop=performance.now();},true);
    new MutationObserver(()=>{
      if (marks.stop && !el('result').hidden && !el('result').classList.contains('processing'))
        marks.ms??=Math.round(performance.now()-marks.stop);
    }).observe(el('result'),{attributes:true,attributeFilter:['class']});
  });
  await el('record').click();
  await el('finishRecording').waitFor();
  if (realtime) {
    const until=seconds=>p.waitForFunction(n=>document.getElementById('recordTime').textContent
      .split(':').reduce((t,v)=>t*60+Number(v),0)>=n,seconds,{polling:seconds===3600?50:500,timeout:700000});
    await until(10);
    assert.match(await el('liveText').innerText(),/wonderful night/i);
    await p.context().setOffline(true);
    for (const seconds of [300,900,1500,1690,1720,2100,2700,3300,3598]) {
      await until(seconds);
      const state=await p.evaluate(()=>({
        time:document.getElementById('recordTime').textContent,
        voices:document.getElementById('liveSpeakerCount').innerText,
        last:document.querySelector('#liveText p:last-child time')?.textContent,
        rows:document.querySelectorAll('#liveText p').length
      }));
      console.log('Live',JSON.stringify(state),'workers',p.workers().length);
      assert.ok(state.rows>0 && state.last);
    }
    await until(3600);
  } else {
    await p.evaluate(()=>window.runHour());
    await el('recordTime').filter({hasText:'01:00:00'}).waitFor();
  }
  const liveCount=await el('liveSpeakerCount').innerText();
  await el('finishRecording').click();
  await waitForResult(p,{timeout:240000});
  console.log(await p.evaluate(()=>window.captureMarks),await el('engine').innerText(),'ASR',await el('modelTime').innerText());
  const duration=await el('player').evaluate(m=>m.duration);
  if (realtime) assert.ok(duration>=3600 && duration<3602);
  else assert.equal(duration,3600);
  async function result(){
    await waitForResult(p,{timeout:240000});
    await el('improve').waitFor();
    assert.ok(await el('notice').isHidden(),await el('notice').textContent());
    assert.equal(await el('player').evaluate(m=>m.duration),duration);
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
  const bytes=(await stat(path)).size;
  assert.equal(bytes,realtime ? 44+Math.round(duration*16000)*2 : 115200044);
  await el('query').fill('wonderful night');
  await p.locator('#text mark.current').waitFor();
  await el('again').click();
  await el('audio').setInputFiles(path);
  assert.equal(await result(),first,'Words, timestamps or speaker labels changed on file upload');
  if (realtime) assert.equal(liveCount,'2 speakers');
  assert.deepEqual(errors,[]);
  console.log(browser.version(),realtime?'1h real time':'1h offline audio clock',bytes,'bytes, 2 speakers, identical TXT on upload',first);
}finally{
  await browser?.close();
  site?.server?.close();
  await rm(work,{recursive:true,force:true});
}
