// Test the distributable ESM in isolation with real speech and speaker models.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {serve} from '../scripts/serve.mjs';
import {spec,stubAppModels} from './pinned.mjs';

const {server,url}=await serve(0,{sdk:true});
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const p=await browser.newPage();
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await stubAppModels(p,spec('ru'));
  await p.route(url+'test',r=>r.fulfill({contentType:'text/html',body:'<input type="file">'}));
  await p.goto(url+'test');
  await p.locator('input').setInputFiles('tests/fixtures/ru.wav');
  const report=await p.evaluate(async backend=>{
    const {LiveAudio,Transcriber}=await import('./tinyasr.mjs');
    const audio=await document.querySelector('input').files[0].arrayBuffer();
    const sample=Float32Array.from(new Int16Array(audio,44),x=>x/32768);
    const asr=new Transcriber({language:'ru',backend});
    const limit=AbortSignal.timeout(120000);
    const verify=(ok,message)=>{if (!ok) throw Error(message);};
    const settings={diarization:true,wordScores:true,dictionary:['тридцать минут | полчаса'],signal:limit};
    const workers=new Map();
    let speakerDrafts=0;
    window.Worker=class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message',({data})=>{
          if (data.type==='partial' && data.turns) speakerDrafts++;
        });
      }
      postMessage(data,...rest) {
        workers.set(this,data.type||'speech');
        super.postMessage(data,...rest);
      }
      terminate() {
        workers.delete(this);
        super.terminate();
      }
    };
    try {
      const live=new LiveAudio();
      const committed=[],previews=[],waves=[];
      let voices=0, analyses=0, playback=0, audioReady=0;
      let changed=Promise.withResolvers();
      const progress=()=>{changed.resolve(); changed=Promise.withResolvers();};
      const result=asr.transcribe(live,{
        ...settings,
        onProgress(event) {
          if (event.type==='segment') committed.push(event);
          if (event.type==='transcribed') audioReady++;
          progress();
        },
        onPartial(parts) {
          verify(parts[0].start===(committed.at(-1)?.end??0),'draft repeated committed speech');
          previews.push(parts);
          progress();
        },
        onSpeakerProgress(event) {
          if (event.type==='analyzing') analyses++;
          if (event.type==='partial') voices=event.duration;
          progress();
        },
        onWaveform({levels}) {waves.push(levels.length);},
        onAudio(blob) {verify(blob===live.wave,'wrong audio'); playback++;}
      });
      async function until(done) {
        while (!done()) await Promise.race([changed.promise,result.then(()=>{throw Error('early EOF');})]);
      }
      for (const seconds of [5,17,23,100.25]) {
        const block=new Float32Array(16000*seconds-live.length);
        for (let i=0;i<block.length;i++) block[i]=sample[(i+live.length)%sample.length];
        live.write(block);
        live.flush();
        await until(()=>voices===seconds && previews.at(-1)?.at(-1).end===seconds);
        if (seconds===5) verify(previews[0][0].text.includes('полчаса'),'dictionary missing in draft');
      }
      verify(committed.length>0 && !audioReady && !playback,'wrong commit lifecycle');
      const before=analyses;
      const wav=live.finish();
      const done=await result;
      verify(playback===1 && audioReady===1,'duplicate completion');
      verify(analyses===before && done.diarization,'re-ran voices on an unchanged tail');
      verify(waves.length===committed.length && committed.length===done.segments.length,'lost waveform');
      verify(done.segments.every(p=>p.end-p.start<=20.00001),'microphone window exceeded the file cap');
      const file=await asr.transcribe(wav,settings);
      verify(JSON.stringify(done.segments)===JSON.stringify(file.segments),'different final speech, scores or timing');
      verify(JSON.stringify(done.diarization.turns)===JSON.stringify(file.diarization.turns),'different speaker turns');
      const revised=await asr.transcribe(wav,{...settings,diarization:false,beam:5,
        previousSegments:done.segments,speakerTurns:done.diarization.turns});
      verify(!revised.diarization && revised.duration===done.duration,'repeated speaker analysis or changed duration');
      verify(revised.segments.length===done.segments.length && revised.segments.every(({start,end,words},i)=>
        start===done.segments[i].start && end===done.segments[i].end &&
        words.every(w=>w.start>=start && w.end<=end)),'Improve moved microphone cues');
      // A quiet partial may have a different gain from the completed take.
      // Check both explicit beam widths with and without prefix reuse.
      for (const beam of [4,5]) {
        const quiet=new LiveAudio();
        const audio=Float32Array.from(sample,x=>x/64);
        const opts={wordScores:true,beam,signal:limit};
        const heard=Promise.withResolvers();
        const stream=asr.transcribe(quiet,{...opts,...(beam===5?{onPartial:()=>heard.resolve()}:{})});
        quiet.write(audio.subarray(0,32000));
        if(beam===5) {
          quiet.flush();
          await Promise.race([heard.promise,stream.then(()=>{throw Error('early quiet EOF');})]);
        }
        quiet.write(audio.subarray(32000));
        const file=quiet.finish();
        const recorded=await stream,replayed=await asr.transcribe(file,opts);
        verify(replayed.text.trim() && JSON.stringify(recorded.segments)===JSON.stringify(replayed.segments),
          'different quiet speech or timing at beam '+beam);
      }
      // A UI may show live text but display the speakers only after Stop.
      const prior=speakerDrafts;
      verify(prior>0,'missing speaker previews with a listener');
      const speechOnly=new LiveAudio();
      const direct=asr.transcribe(speechOnly,{...settings,onPartial() {
        if (speechOnly.wave) return;
        speechOnly.write(sample);
        speechOnly.finish();
      }});
      speechOnly.write(sample);
      const complete=await direct;
      verify(speakerDrafts===prior,'computed speaker drafts with no listener');
      const replay=await asr.transcribe(speechOnly.wave,settings);
      verify(JSON.stringify(complete.diarization.turns)===JSON.stringify(replay.diarization.turns),
        'omitting speaker drafts changed final turns');
      const cancelled=new AbortController();
      const next=new LiveAudio();
      const aborted=asr.transcribe(next,{...settings,signal:AbortSignal.any([cancelled.signal,limit]),
        onPartial:()=>cancelled.abort()});
      next.write(sample);
      const name=await aborted.then(()=>'',error=>error.name);
      verify(name==='AbortError' && !workers.size,'cancel left a worker');
      // Simulate loss of the independent voice worker while speech is active.
      const take=new LiveAudio();
      const broken=Promise.withResolvers();
      const running=asr.transcribe(take,{...settings,onSpeakerProgress(event) {
        if (event.type==='partial') broken.resolve();
      }});
      take.write(sample);
      await Promise.race([broken.promise,running]);
      const model=[...workers.keys()].find(worker=>workers.get(worker)==='voice-model');
      model.dispatchEvent(new ErrorEvent('error',{message:'speaker unavailable'}));
      await new Promise(resolve=>setTimeout(resolve,0));
      verify([...workers.values()].join()==='speech','speaker failure retained workers');
      take.write(sample);
      take.finish();
      const recovered=await running;
      verify(recovered.speakerError && recovered.text.includes('полчаса'),'speaker failure discarded speech');
      return {backend:done.backend,duration:done.duration,committed:committed.length,previews:previews.length,analyses};
    } finally {
      asr.close();
      verify(workers.size===0,'close left a worker');
    }
  },process.env.CPU?'cpu':'auto');
  assert.deepEqual(errors,[]);
  console.log(browser.version(),report,'live SDK parity, pause, cancellation and speaker failure passed');
} finally {
  await browser.close();
  server.close();
}
