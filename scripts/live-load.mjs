// Diagnostic only. No GPU queries or browser process counters ship in the app.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

// Quiet, nonzero stationary background near -52 dBFS, with two hum tones.
function room(seconds) {
  const samples=new Int16Array(16000*seconds);
  let seed=1771;
  for (let i=0;i<samples.length;i++) {
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    const t=2*Math.PI*i/16000;
    samples[i]=Math.round(118*(seed/2147483648-1)+49*Math.sin(100*t)+37*Math.cos(173*t));
  }
  return Buffer.from(samples.buffer);
}

export function extraInputs(english) {
  const cut=8*32000;
  return [
    {name:'room',language:'en',pcm:room(16)},
    {name:'pauses',language:'en',pcm:Buffer.concat([english.subarray(0,cut),room(6),english.subarray(cut),room(10)])},
    {name:'background',language:'en',pcm:Buffer.concat([english,english]),background:true}
  ];
}

// Run inside each model's JavaScript realm. Store the timestamps on-device,
// with only one map per device after the timed interval. The existing
// calibration queries belong to the warm-up and must not be replaced.
export function traceDevice() {
  if (!self.GPUAdapter) return;
  let role='speech';
  self.addEventListener('message',({data})=>{
    if (data?.type==='voice-model') role='speakers';
  });
  const request=GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice=async function(options={}) {
    if (!this.features.has('timestamp-query')) throw Error('Load benchmark needs WebGPU timestamp queries');
    const requiredFeatures=[...new Set([...(options.requiredFeatures??[]),'timestamp-query'])];
    const device=await request.call(this,{...options,requiredFeatures});
    const capacity=1024, size=capacity*256;
    const query=device.createQuerySet({type:'timestamp',count:capacity*2});
    const times=device.createBuffer({size,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.QUERY_RESOLVE});
    const create=device.createCommandEncoder.bind(device);
    const samples=[];
    device.createCommandEncoder=(...args)=>{
      const cmd=create(...args);
      const begin=cmd.beginComputePass.bind(cmd),finish=cmd.finish.bind(cmd);
      const pending=[];
      cmd.beginComputePass=(descriptor={})=>{
        if (descriptor.timestampWrites) return begin(descriptor);
        const index=samples.length;
        if (index>=capacity) throw Error('Too many compute passes in the benchmark');
        const sample={at:performance.timeOrigin+performance.now(),groups:0};
        samples.push(sample);
        pending.push(index);
        const pass=begin({...descriptor,timestampWrites:{querySet:query,
          beginningOfPassWriteIndex:2*index,endOfPassWriteIndex:2*index+1}});
        const dispatch=pass.dispatchWorkgroups.bind(pass);
        pass.dispatchWorkgroups=(x,y=1,z=1)=>{
          sample.groups+=x*y*z;
          dispatch(x,y,z);
        };
        return pass;
      };
      cmd.finish=(...args)=>{
        for (const i of pending) cmd.resolveQuerySet(query,2*i,2,times,i*256);
        return finish(...args);
      };
      return cmd;
    };
    const channel=new BroadcastChannel('live-load');
    channel.onmessage=async({data})=>{
      if (data.start==null) return;
      const read=device.createBuffer({size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
      try {
        const cmd=create();
        cmd.copyBufferToBuffer(times,0,read,0,size);
        device.queue.submit([cmd.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const values=new BigUint64Array(read.getMappedRange());
        const durations=[];
        let gpuMs=0,groups=0,zeroMs=0;
        for (const [i,sample] of samples.entries()) {
          if (sample.at<data.start) continue;
          const ms=Number(values[i*32+1]-values[i*32])/1e6;
          if (!(ms>=0 && ms<=30000)) throw Error('Invalid timestamp pair');
          durations.push(ms);
          if (!ms) zeroMs++;
          gpuMs+=ms;
          groups+=sample.groups;
        }
        // All inputs, including the room recording, contain nonzero PCM.
        if (!groups || !gpuMs) throw Error('No measured GPU work for '+role);
        channel.postMessage({role,gpuMs,groups,passes:durations.length,zeroMs,
          durations:data.timeline ? durations : undefined});
      } catch (e) { channel.postMessage({error:e.message}); }
      finally {read.destroy();times.destroy();query.destroy();channel.close();}
    };
    return device;
  };
}

export async function installMeter(page,session,site,measureGPU) {
  // This Chromium instance has just one test page. Include renderer,
  // browser, GPU process and utility threads, but no other running apps.
  let before;
  await page.exposeFunction('measureCPU',async()=>{
    const {processInfo}=await session.send('SystemInfo.getProcessInfo');
    const ids=processInfo.map(p=>String(p.id));
    const sample={cpuMs:processInfo.reduce((sum,p)=>sum+p.cpuTime*1000,0)};
    if (process.env.TINYASR_MAC_COUNTERS==='1') {
      const raw=execFileSync('target/live-counters',ids,{encoding:'utf8',timeout:3000});
      Object.assign(sample,JSON.parse(raw));
    }
    if (!before) {before={ids,sample};return;}
    for (const id of before.ids) assert.ok(ids.includes(id),'a measured Chrome process exited');
    for (const key of Object.keys(sample)) {
      sample[key]=Math.round(sample[key]-before.sample[key]);
      assert.ok(Number.isSafeInteger(sample[key]) && sample[key]>0,'invalid Chrome counter: '+key);
    }
    return sample;
  });
  if (!measureGPU) return;
  const worker=await readFile(resolve(site.directory,'worker.js'),'utf8');
  await page.route(site.url+'worker.js',route=>route.fulfill({
    contentType:'text/javascript',body:'('+traceDevice.toString()+')();\n'+worker
  }));
  await page.addInitScript(()=>{
    window.measureGPU=start=>new Promise((resolve,reject)=>{
      const channel=new BroadcastChannel('live-load');
      const timeout=setTimeout(()=>end('Missing speech or speaker timestamps'),5000);
      const devices={};
      function end(reason) {
        clearTimeout(timeout);
        channel.close();
        if (reason) reject(Error(reason));
        else resolve({gpuMs:Math.round(devices.speech.gpuMs+devices.speakers.gpuMs),
          groups:devices.speech.groups+devices.speakers.groups,devices});
      }
      channel.onmessage=({data})=>{
        if (data.error) return end(data.error);
        const {role,...metrics}=data;
        if (!['speech','speakers'].includes(role) || devices[role]) return end('Unexpected GPU report');
        devices[role]=metrics;
        if (devices.speech && devices.speakers) end();
      };
      channel.postMessage({start});
    });
  });
}
