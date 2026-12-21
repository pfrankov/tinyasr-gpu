// Replay identical microphone blocks at real speed through the actual model
// and recording view. Word ends are hand marked, independent of ASR timings.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';
import {spec,stubAppModels} from '../tests/pinned.mjs';
import {extraInputs,installMeter} from './live-load.mjs';

const args=process.argv.slice(2);
const extended=args.includes('--long');
const [backend='webgpu',runs='1',mode,...rest]=args.filter(x=>x!=='--long');
const {LIVE_CASE,LIVE_PAIR}=process.env;
const firstPair=LIVE_PAIR===undefined ? 1 : Number(LIVE_PAIR);
const lastPair=LIVE_PAIR===undefined ? Number(runs) : firstPair;
const sustained=mode==='--sustained';
const profile=mode==='--load'||sustained;
const gpuTiming=mode==='--load' && backend==='webgpu';
if (!['webgpu','cpu'].includes(backend) || !/^[1-5]$/.test(runs) || (mode && !profile) ||
    rest.length || (extended && sustained)) {
  throw Error('Usage: node scripts/benchmark-live-words.mjs webgpu|cpu [1..5] [--long] [--load] or [--sustained]');
}
if (!Number.isInteger(firstPair) || firstPair<1 || firstPair>Number(runs))
  throw Error('LIVE_PAIR must identify a pair in the requested run count');
const clips=[
  {language:'ru',parts:[
    {file:'tests/fixtures/ru.wav',ms:5400,
      text:'стоит уделить полчаса и прогуляться по необычной деревне',
      ends:[1260,1600,2240,2330,2890,2980,3570,4060]},
    {file:'tests/fixtures/white-nights-ru.opus',ms:8000,
      text:'ночь первая была чудная ночь такая ночь которая разве только и может быть тогда когда мы молоды любезный читатель',
      ends:[1220,1730,2700,3150,3500,3920,4180,4500,4790,5050,5120,5370,5560,5930,6170,6300,6760,7210,7690]}
  ]},
  {language:'en',parts:[
    {file:'web/example-en.opus',ms:8000,
      text:'it was a wonderful night such a night as is only possible when we are young dear reader',
      ends:[1100,1250,1310,2010,2420,3180,3270,3710,4150,4290,4680,5180,5310,5420,5540,6020,6490,6820]},
    {file:'web/example-en.opus',start:1820,ms:8000,
      text:'that is utterly alone alone entirely alone do you know what it means to be alone',
      ends:[440,670,1130,1560,2950,3600,4120,4520,4620,4840,4950,5030,5320,5500,5640,6100]}
  ]}
];
const words=s=>s.toLowerCase().match(/\p{L}+/gu)??[];
const hash=s=>createHash('sha256').update(s).digest('hex');

// Align each growing hypothesis in order. Prefer earlier occurrences of
// repeated words, allowing omissions and corrections within the sentence.
function matches(reference,text) {
  const seen=words(text);
  const lengths=Array.from({length:reference.length+1},()=>new Uint16Array(seen.length+1));
  for (let i=0;i<reference.length;i++) for (let j=0;j<seen.length;j++) {
    lengths[i+1][j+1]=reference[i]===seen[j] ? 1+lengths[i][j] : Math.max(lengths[i+1][j],lengths[i][j+1]);
  }
  const result=new Set();
  let i=reference.length,j=seen.length;
  while (i && j) {
    if (lengths[i-1][j]===lengths[i][j]) i--;
    else if (lengths[i][j-1]===lengths[i][j]) j--;
    else { result.add(--i);j--; }
  }
  return result;
}

function measure({parts},{frames,done,final,changes}) {
  const reference=[],end=[];
  let offset=0;
  for (const {text,ends,ms} of parts) {
    assert.equal(words(text).length,ends.length);
    reference.push(...words(text));
    end.push(...ends.map(t=>t+offset));
    offset+=ms;
  }
  const first=[],stable=[];
  const accepted=matches(reference,final);
  for (const [t,value] of [...frames,[done,final]]) {
    // Ignore guesses for words whose predecessor is still being spoken.
    const limit=1+end.filter(time=>time<=t).length;
    const shown=matches(reference.slice(0,limit),value);
    for (const i of accepted) {
      if (!shown.has(i)) { stable[i]=undefined;continue; }
      first[i]??=t;
      stable[i]??=t;
    }
  }
  const lag=a=>[...accepted].sort((a,b)=>a-b).map(i=>Math.max(0,a[i]-end[i]));
  const additions=changes.map((n,i)=>n-(changes[i-1]??0)).filter(n=>n>0);
  return {reference:reference.length,matched:accepted.size,indices:[...accepted].sort((a,b)=>a-b),
    updates:additions.length,singles:additions.filter(n=>n===1).length,
    firstMs:lag(first),stableMs:lag(stable)};
}

function decode({file,ms,start=0}) {
  const pcm=execFileSync('ffmpeg',['-nostdin','-v','error','-ss',String(start),'-i',file,
    '-af','aresample=16000,atrim=end_sample='+ms*16,'-ac','1','-f','s16le','-'],{timeout:30000});
  assert.equal(pcm.length,ms*32);
  return pcm;
}

async function run(page,{language,pcm,background},url) {
  await stubAppModels(page,spec(language));
  await page.goto(url);
  return page.evaluate(async({backend,language,encoded,profile,background,gpuTiming})=>{
    const {Transcriber,LiveAudio}=await import('./transcriber.js');
    const {liveTranscript}=await import('./live-transcript.js');
    const el=id=>document.getElementById(id);
    const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    const pcm=Float32Array.from(new Int16Array(bytes.buffer),x=>x/32768);
    const asr=new Transcriber({language,backend});
    const options={wordScores:true,diarization:true};
    const control=new LiveAudio();
    control.write(pcm);
    const exact=d=>JSON.stringify({segments:d.segments,turns:d.diarization?.turns});
    const abort=new AbortController();
    const root=el('liveText');
    const frames=[],changes=[];
    let frame,start,last='';
    const now=()=>Math.round(performance.now()-start);
    function inspect(){
      frame=0;
      let pending=false;
      const text=Array.from(root.querySelectorAll('bdi'),row=>Array.from(row.childNodes,node=>{
        if(node.nodeType===1 && Number(getComputedStyle(node).opacity)<.5) {
          pending=true;
          return '';
        }
        return node.textContent;
      }).join('')).join(' ');
      if(text!==last) { frames.push([now(),text]);last=text; }
      if(pending) frame=requestAnimationFrame(inspect);
    }
    const observer=new MutationObserver(()=>{
      const n=Array.from(root.querySelectorAll('bdi'),row=>row.textContent.match(/\p{L}+/gu)?.length??0)
        .reduce((a,b)=>a+b,0);
      if(n!==changes.at(-1)) changes.push(n);
      frame ||= requestAnimationFrame(inspect);
    });
    try {
      const upload=await asr.transcribe(control.finish(),options);
      if(!upload.diarization) throw Error('Missing speaker reference');
      if (upload.diarization.backend.toLowerCase()!==backend) throw Error('Unexpected reference speaker backend');
      el('choose').classList.add('capturing');
      el('recorder').hidden=el('recordMeter').hidden=el('finishRecording').hidden=false;
      await document.fonts.ready;
      if (!profile) observer.observe(root,{childList:true,subtree:true,characterData:true});
      const audio=new LiveAudio();
      // The older build keeps computing drafts when hidden and ignores
      // this flag. Both pages stay foregrounded to isolate the policy.
      if (background) audio.previewEnabled=false;
      let drafts=0,voiceUpdates=0;
      const source=profile ? {transcribe(file,opts){
        return asr.transcribe(file,{...opts,
          onPartial(parts) { drafts++;opts.onPartial(parts); },
          onSpeakerProgress(event) {
            if(event.type==='analyzing') voiceUpdates++;
            opts.onSpeakerProgress(event);
          }
        });
      }} : asr;
      if (profile) await window.measureCPU();
      start=performance.now();
      const live=liveTranscript(source,audio,{...options,signal:abort.signal},()=>false);
      let late=0;
      for(let i=0;i<pcm.length;i+=2048) {
        const end=Math.min(i+2048,pcm.length);
        const wait=end/16-now();
        if (wait>0) await new Promise(resolve=>setTimeout(resolve,wait));
        late=Math.max(late,now()-end/16);
        audio.write(pcm.subarray(i,end));
      }
      const stop=now();
      const wav=audio.finish();
      observer.disconnect();
      cancelAnimationFrame(frame);
      await live.settle();
      const result=await live.finish(wav,{onAudio(){},onWaveform(){},onProgress(){},onSpeakerProgress(){},onLiveTurns(){}});
      const done=now();
      const load=profile ? {...await window.measureCPU(),drafts,voiceUpdates,
        startedAtMs:Math.round(performance.timeOrigin+start),wallMs:done} : {};
      if(gpuTiming) Object.assign(load,await window.measureGPU(performance.timeOrigin+start));
      if(result.diarization?.backend.toLowerCase()!==backend) throw Error('Unexpected live speaker backend');
      if(exact(result)!==exact(upload)) throw Error('Live and file results differ');
      if(!profile && !frames.length) throw Error('No live frames');
      return {frames,changes,done,stopMs:done-stop,late,load,engine:result.backend,
        computeMs:Math.round(result.computeMs),final:result.text,output:exact(result)};
    } finally {
      observer.disconnect();
      cancelAnimationFrame(frame);
      abort.abort();
      asr.close();
    }
  },{backend,language,profile,background,gpuTiming,encoded:pcm.toString('base64')});
}

const sites=[];
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const {BASELINE_DIR,CANDIDATE_DIR='dist'}=process.env;
  const session=profile ? await browser.newBrowserCDPSession() : null;
  if (BASELINE_DIR) sites.push({version:'before',directory:BASELINE_DIR,...await serve(0,{directory:BASELINE_DIR})});
  sites.push({version:'after',directory:CANDIDATE_DIR,...await serve(0,{directory:CANDIDATE_DIR})});
  for(const clip of clips) {
    // Cross multiple commit points while retaining every hand-marked word.
    if (extended) clip.parts=Array(3).fill(clip.parts).flat();
    clip.pcm=Buffer.concat(clip.parts.map(decode));
  }
  if(sustained) {
    // Leave GPU command recording untouched for external power sampling.
    const meeting=extraInputs(clips[1].pcm).find(clip=>clip.name==='pauses');
    clips.splice(0,clips.length,{name:'meeting',language:'en',pcm:Buffer.concat(Array(3).fill(meeting.pcm))});
  } else if(profile && !extended) clips.push(...extraInputs(clips[1].pcm));
  // A competing workload can interrupt one measurement. Re-run the
  // entire pair in its original order, including a new warm-up for both.
  const selected=LIVE_CASE===undefined?clips:clips.filter(c=>(c.name??'speech-'+c.language)===LIVE_CASE);
  if (!selected.length) throw Error('Unknown LIVE_CASE for this benchmark');
  for(const clip of selected){
    const expected=new Map();
    let positions;
    for(let pair=firstPair;pair<=lastPair;pair++) for (const site of pair%2?sites:[...sites].reverse()) {
      const page=await browser.newPage({locale:clip.language,viewport:{width:1280,height:800},reducedMotion:'no-preference'});
      try {
        if(profile) await installMeter(page,session,site,gpuTiming);
        const d=await run(page,clip,site.url);
        const output=hash(d.output);
        // Long takes can use different clocks across releases. Each run
        // above has already matched its own file replay, including turns.
        const key=clip.pcm.length>16*32000 ? site.version : 'short';
        if(!expected.has(key))expected.set(key,output);
        assert.equal(output,expected.get(key),'Final text, timing, margins or speakers changed');
        assert.equal(d.engine.toLowerCase(),backend);
        const observation=profile?{scenario:clip.name??'speech',...d.load}:measure(clip,d);
        if (!profile) {
          positions??=observation.indices;
          assert.deepEqual(observation.indices,positions,'Latency requires the same matched words in both builds');
        }
        console.log(JSON.stringify({pair,version:site.version,browser:browser.version(),backend,language:clip.language,
          input:hash(clip.pcm),durationMs:clip.pcm.length/32,
          ...observation,
          stopMs:d.stopMs,computeMs:d.computeMs,maxInputLatenessMs:d.late,output}));
      } finally {await page.close();}
    }
  }
} finally {
  await browser.close();
  for (const site of sites) site.server.close();
}
