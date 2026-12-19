import {liveReader} from './live-audio.js';
import {waveRate} from './soundtrack.js';

// With 16 seconds plus 2 seconds of lookahead, audio::cut can no longer
// change its mind. Only the unfinished suffix may be replaced by a preview.
export async function liveSpeech(port,{cut,infer,commit,preview}) {
  const read=liveReader(port);
  const buffer=new Float32Array(18*waveRate);
  const interval=8192; // four worklet blocks, 512 ms
  let start=0, used=0, minimum=interval, cached=[], quiet=false;
  try {
    for (;;) {
      const {pcm,samples,ended}=await read(minimum,start+used,buffer.length-used);
      buffer.set(pcm,used);
      used+=pcm.length;
      const final=ended && start+used===samples;
      if (!final && used<2560) continue;
      const complete=used===buffer.length;
      // Permit one update after speech ends. During sustained silence wait
      // for new speech or the next mandatory boundary instead of re-encoding.
      const silent=pcm.length>0 && pcm.every(value=>Math.abs(value)<1/2048);
      if (quiet && silent && !complete && !final) {
        minimum=start+Math.min(buffer.length,used+interval);
        continue;
      }
      quiet=silent;
      const before=performance.now();
      const parts=[];
      let offset=0;
      do {
        // Short drafts already fit. Feature extraction validates the PCM,
        // so avoid transferring the same samples into WASM twice.
        const left=used-offset;
        const length=left>=2560 && left<=16*waveRate ? left : cut(buffer.subarray(offset,used));
        const at=start+offset;
        const match=cached.find(item=>item.at===at && item.length===length);
        const part=match?.part ?? await infer(buffer.subarray(offset,offset+length));
        if (complete || final) commit(part);
        else parts.push({at,length,part});
        offset+=length;
      } while (!complete && offset<used);
      if (final && offset===used) return;
      if (complete) {
        // Keep the other half of a two-window draft if it still matches.
        start+=offset;
        buffer.copyWithin(0,offset,used);
        used-=offset;
        cached=cached.filter(item=>item.at>=start);
        minimum=start+used;
      } else {
        cached=parts;
        preview(parts);
        // Short prompts get the quickest updates. Space longer prefixes
        // out to about 1.25 s and limit speculative load on slower devices.
        const cost=Math.ceil((performance.now()-before)*waveRate/1000);
        const cadence=Math.min(1.25*waveRate,Math.round(used/9));
        const next=Math.max(interval,cadence,Math.min(3*waveRate,4*cost));
        minimum=start+Math.min(buffer.length,used+next);
      }
    }
  } finally {
    port.close();
  }
}
