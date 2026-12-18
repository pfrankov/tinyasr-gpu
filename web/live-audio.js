import {maxWaveSamples, playbackWave, writePCM16} from './soundtrack.js';

const block=32768;

// Append-only, mono 16 kHz. The download is also the backing store for both
// consumers. A late model or a suspended tab cannot build a queue of messages.
export class LiveAudio {
  #parts=[];
  #pending=new Int16Array(block);
  #samples=0;
  #flushed=0;
  #waiting=new Set();
  #wave;

  get length() { return this.#samples; }
  get wave() { return this.#wave; }

  write(pcm) {
    if (this.#wave) throw Error('Recording is closed');
    if (!(pcm instanceof Float32Array)) throw new TypeError('Expected mono Float32 PCM at 16 kHz');
    if (this.length+pcm.length>maxWaveSamples) throw new RangeError('Recording exceeds the WAV limit');
    for (let offset=0; offset<pcm.length;) {
      const start=this.length%block;
      const count=Math.min(block-start,pcm.length-offset);
      writePCM16(this.#pending.subarray(start),pcm.subarray(offset,offset+count));
      this.#samples+=count;
      offset+=count;
      if (start+count===block) this.#parts.push(new Blob([this.#pending]));
    }
    this.#notify();
  }

  flush() {
    this.#flushed=this.length;
    this.#notify();
  }

  finish() {
    if (!this.#wave) {
      const n=this.length%block;
      if (n) this.#parts.push(new Blob([this.#pending.subarray(0,n)]));
      this.#wave=playbackWave(this.#parts);
      this.#parts=[];
      this.#pending=null;
      this.#notify();
    }
    return this.#wave;
  }

  #notify() {
    for (const send of this.#waiting) send();
  }

  #slice(from,end) {
    if (this.#wave) return this.#wave.slice(44+from*2,44+end*2);
    const index=Math.floor(from/block);
    const parts=this.#parts.slice(index,Math.ceil(end/block));
    if (end>this.#parts.length*block) parts.push(this.#pending.subarray(0,end%block));
    return new Blob(parts).slice((from%block)*2,(from%block+end-from)*2);
  }

  // One outstanding range per worker. Wake on enough audio, pause or EOF.
  connect() {
    const {port1,port2}=new MessageChannel();
    let last=0,request;
    const send=()=>{
      const {minimum,from,limit}=request;
      if (!this.#wave && this.length<minimum && this.#flushed<=last) return;
      this.#waiting.delete(send);
      const samples=this.length;
      if (minimum) last=samples;
      const block=limit ? this.#slice(from,Math.min(samples,from+limit)) : null;
      port1.postMessage({block,samples,ended:Boolean(this.#wave)});
    };
    port1.onmessage=({data})=>{
      request=data;
      this.#waiting.add(send);
      send();
    };
    const close=()=>{
      this.#waiting.delete(send);
      port1.close();
    };
    return {port:port2,close};
  }
}

export function liveReader(port) {
  return async (minimum,from,limit)=>{
    const {block,samples,ended}=await new Promise((resolve,reject)=>{
      port.onmessage=({data})=>resolve(data);
      port.onmessageerror=()=>reject(Error('Invalid audio block'));
      port.postMessage({minimum,from,limit});
    });
    if (!block) return {samples,ended};
    const raw=new Int16Array(await block.arrayBuffer());
    const pcm=new Float32Array(raw.length);
    for (let i=0;i<raw.length;i++) pcm[i]=raw[i]/32768;
    return {samples,ended,pcm};
  };
}
