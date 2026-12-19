import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveAudio, liveReader} from '../web/live-audio.js';
import {playbackPart, playbackWave} from '../web/soundtrack.js';
import {liveSpeech} from '../web/live-asr.js';
import {liveVoices,voiceBatches,voiceGrid} from '../web/voice-batches.js';

test('live ASR and speakers read independent slices of the exact PCM16 download', async t => {
  const audio=new LiveAudio();
  const connect=()=>{
    const {port,close}=audio.connect();
    t.after(close);
    return liveReader(port);
  };
  const speech=connect(), voices=connect();
  const input=Float32Array.from({length:71073},(_,i)=>1.1*Math.sin(i/20));
  const expected=playbackWave([playbackPart(input)]);
  const read=async (reader,min,offset,limit)=>{
    const {samples,ended,pcm}=await reader(min,offset,limit);
    const bytes=await expected.slice(44+offset*2,44+Math.min(samples,offset+limit)*2).arrayBuffer();
    assert.deepEqual(pcm,Float32Array.from(new Int16Array(bytes),x=>x/32768));
    return {samples,ended};
  };
  const first=read(speech,32000,0,18000);
  const second=read(voices,80000,32001,80000);
  audio.write(input.subarray(0,31000));
  audio.write(input.subarray(31000,33002));
  assert.deepEqual(await first,{samples:33002,ended:false});
  audio.write(input.subarray(33002));
  assert.deepEqual(await read(speech,50000,32567,40000),{samples:71073,ended:false});
  const wav=audio.finish();
  assert.deepEqual(await second,{samples:71073,ended:true});
  assert.deepEqual(await read(speech,72000,71073,50),{samples:71073,ended:true});
  assert.deepEqual(await wav.arrayBuffer(),await expected.arrayBuffer());
  assert.throws(()=>audio.write(input));
});

test('pausing releases a waiting preview once without ending the recording', async t => {
  const audio=new LiveAudio();
  const {port,close}=audio.connect();
  t.after(close);
  const read=liveReader(port);
  audio.write(new Float32Array(5000));
  const preview=read(12000,0,12000);
  audio.flush();
  assert.equal((await preview).samples,5000);
  const next=read(12000,5000,12000);
  audio.write(new Float32Array(7000));
  assert.equal((await next).pcm.length,7000);
  audio.finish();
});

test('fast speech previews keep up with a new word even late in a phrase',async t=>{
  const audio=new LiveAudio();
  const {port,close}=audio.connect();
  t.after(close);
  const previews=[],commits=[];
  const spoken=n=>new Float32Array(n).fill(.1);
  const first=12*16000;
  const run=liveSpeech(port,{
    infer:pcm=>pcm.length,
    commit:samples=>commits.push(samples),
    preview(parts) {
      previews.push(parts.at(-1).part);
      if (previews.length===1) audio.write(spoken(4096)); // two 128 ms microphone blocks
      else audio.finish();
    }
  });
  audio.write(spoken(first));
  // Stop also wakes the old, slow policy. It must not be needed to see the word.
  const timer=setTimeout(()=>audio.finish(),1000);
  try { await run; } finally { clearTimeout(timer); }
  assert.deepEqual(previews,[first,first+4096]);
  assert.deepEqual(commits,[first+4096]);
});

test('a consumer without previews only processes confirmed audio',async t=>{
  const audio=new LiveAudio();
  const {port,close}=audio.connect();
  t.after(close);
  const calls=[],sent=[];
  const run=liveSpeech(port,{
    cut:()=>12*16000,
    infer(pcm) {
      calls.push(pcm.length);
      return pcm.length;
    },
    commit(n) { sent.push(n); }
  });
  audio.write(new Float32Array(9000).fill(.1));
  audio.flush();
  await new Promise(resolve=>setImmediate(resolve));
  audio.write(new Float32Array(19*16000-9000).fill(.2));
  audio.finish();
  await run;
  assert.deepEqual(calls,[12*16000,7*16000]);
  assert.deepEqual(sent,calls);
});

test('only complete cuts commit, and a paused draft can be committed without another inference', async t=>{
  const audio=new LiveAudio();
  const {port,close}=audio.connect();
  t.after(close);
  const sent=[],calls=[],views=[],cuts=[];
  const voiced=n=>new Float32Array(n*16000).fill(.2);
  const speech=liveSpeech(port,{
    cut(pcm) { cuts.push(pcm.length/16000);return Math.min(12*16000,pcm.length); },
    infer(pcm) {
      calls.push(pcm.length/16000);
      return pcm.length/16000;
    },
    commit:n=>sent.push(n),
    preview(parts) {
      views.push(parts.map(p=>[p.at/16000,p.part]));
      if (views.length===1) {
        assert.deepEqual(sent,[]);
        audio.write(voiced(2));
      } else {
        assert.deepEqual(sent,[12]);
        audio.finish();
      }
    }
  });
  audio.write(voiced(17));
  await speech;
  assert.deepEqual(views,[[[0,12],[12,5]],[[12,7]]]);
  assert.deepEqual(sent,[12,7]);
  assert.deepEqual(cuts,[17,18]);
  assert.deepEqual(calls,[12,5,7]);
});

test('the last short recording reports the same minimum as a file',async t=>{
  const audio=new LiveAudio();
  const {port,close}=audio.connect();
  t.after(close);
  audio.write(new Float32Array(200));
  audio.finish();
  await assert.rejects(liveSpeech(port,{
    cut(){throw Error('At least 160 ms');},
    infer(){throw Error('Unexpected inference');}
  }),/160 ms/);
});

test('the speaker grid covers intermediate lengths without gaps or duplicate padding',()=>{
  for (let n=1499198;n<=4180002;n+=283) {
    const {step,starts,windows}=voiceGrid(n/16000);
    let end=0;
    for (let i=0;i<windows;i++) {
      const at=(starts?.[i] ?? i*step)*270;
      assert.ok(at<=end && end<n);
      if (i) assert.ok(at+160000-end>=43200 && at+160000-end<=129600);
      end=at+160000;
    }
    assert.ok(end>=n);
  }
});

test('a late speaker model only receives the final grid after EOF',async t=>{
  const audio=new LiveAudio();
  const length=180*16000+75;
  audio.write(new Float32Array(length));
  audio.finish();
  const {port,close}=audio.connect();
  t.after(close);
  const batches=[];
  const result=await liveVoices(port,7,({pcm,samples})=>{
    const n=pcm.length/160000;
    batches.push({n,samples});
    return {activity:new Uint8Array(n),support:new Uint16Array(n),vectors:new Float32Array(n)};
  },()=>assert.fail('late draft after stop'));
  assert.equal(result.packets.length,32);
  assert.deepEqual(batches.map(b=>b.n),[7,7,7,7,4]);
  assert.equal(batches.at(-1).samples,length);
});

test('voice analysis reuses every full observation across both grid transitions and matches WAV',async t=>{
  const audio=new LiveAudio();
  const {port,close}=audio.connect();
  t.after(close);
  const lengths=[93,102,165,259,265].map(n=>n*16000+17);
  const source=new Float32Array(lengths.at(-1));
  for (let i=0;i<source.length;i++) source[i]=(i%32768-16384)/32768;
  const observed=[], analyzed=new Set();
  let stopped=false;
  function append() {
    const n=lengths[observed.length];
    if (!n) {
      stopped=true;
      audio.finish();
      return;
    }
    audio.write(source.subarray(audio.length,n));
  }
  const size=160000;
  function check(batch) {
    const {pcm,last}=batch;
    const values=[];
    for (let end=pcm.length;end>0;end-=size) {
      const count=end===pcm.length?last:size;
      const part=pcm.subarray(end-size,end-size+count);
      values.push([part[0],part.at(-1),count]);
    }
    return values.reverse();
  }
  const result=liveVoices(port,7,({pcm,last,samples})=>{
    assert.ok(!stopped,'inference repeated at stop');
    const stride=audio.length<261*16000 ? 43200 : 129600;
    for (let i=0;i<pcm.length/size;i++) {
      const at=samples-last-i*stride;
      if (i || last===size) {
        assert.ok(!analyzed.has(at),'immutable speaker window analyzed twice');
        analyzed.add(at);
      }
    }
    const vectors=Float32Array.from(check({pcm,last,samples}).flat());
    return {activity:new Uint8Array(),support:new Uint16Array(),vectors};
  },snapshot=>{
    observed.push(snapshot);
    append();
  });
  append();
  const final=await result;
  assert.deepEqual(final,observed.at(-1));
  for (const [i,snapshot] of observed.entries()) {
    const grid=voiceGrid(lengths[i]/16000);
    const expected=[];
    for await (const batch of voiceBatches({next_pcm:()=>null},source.subarray(0,lengths[i]),7,
      grid.step,true,grid.starts)) expected.push(...check(batch));
    assert.equal(expected.length,grid.windows);
    assert.deepEqual(snapshot.packets.map(p=>Array.from(p.vectors)),expected);
  }
});
