// Compare live reuse with complete, independent WASM passes on the same
// device. Test shrinking windows, a shifted cut, changed PCM and new takes.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {serve} from '../scripts/serve.mjs';
import {spec} from './pinned.mjs';

const [backend='webgpu',language='ru']=process.argv.slice(2);
const {server,url}=await serve(0,{directory:process.env.CANDIDATE_DIR});
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(url+'check',r=>r.fulfill({body:'<input type=file multiple>',contentType:'text/html'}));
  await page.goto(url+'check');
  await page.locator('input').setInputFiles([
    resolve(process.env.TINYASR_MODELS_DIR||'.cache',spec(language).name+'.gz'),'tests/fixtures/ru.wav'
  ]);
  const report=await page.evaluate(async ({backend,language,pack})=>{
    const {default:init,FeatureExtractor,TinyASR}=await import('./tinyasr.js');
    const {unpack}=await import('./weights.js');
    await init();
    let groups=0,kernels=0,parameters=0,device;
    if (backend==='webgpu') {
      const open=GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice=async function(...args) {
        device=await open.apply(this,args);
        return device;
      };
      const dispatch=GPUComputePassEncoder.prototype.dispatchWorkgroups;
      GPUComputePassEncoder.prototype.dispatchWorkgroups=function(x,y=1,z=1) {
        kernels++;
        groups+=x*y*z;
        return dispatch.call(this,x,y,z);
      };
      const upload=GPUQueue.prototype.writeBuffer;
      GPUQueue.prototype.writeBuffer=function(buffer,offset,src,start=0,size) {
        if (buffer.usage & GPUBufferUsage.UNIFORM) {
          const unit=src.BYTES_PER_ELEMENT??1;
          parameters+=size===undefined ? src.byteLength-start*unit : size*unit;
        }
        return upload.apply(this,arguments);
      };
    }
    const [archive,source]=document.querySelector('input').files;
    const model=await unpack(pack,new Uint8Array(await archive.arrayBuffer()));
    // In Auto, require a real GPU for every comparison before forcing a loss.
    const engine=await TinyASR.load(model,language,backend==='webgpu'?'auto':backend);
    const decoder=engine.take_decoder();
    decoder.configure(language==='ru'?'деревне':'',1);
    if (backend==='webgpu') await engine.prepare_search(decoder,1);
    const clip=new Int16Array(await source.arrayBuffer(),44);
    const pcm=Float32Array.from({length:320000},(_,i)=>clip[(i+17600)%clip.length]/32768);
    const windows=[[0,2560],[0,4096],[0,8855],[0,9001],[0,31720],[0,66175],[0,67709],
      [0,131072],[0,132611],[0,156788],[0,189515],[0,210304],[0,247990],[0,256000],
      [0,177661],[0,177661,true],[41023,60997],[41023,205231],[41023,216097],[1,256000],
      [0,260096],[0,304481],[0,320000],[0,320000,true],[32000,207705]];
    const cases=[],work=[];
    try {
      for(const live of [false,true,true]){
        const bank=FeatureExtractor.create(live);
        engine.set_live(live);
        decoder.set_live(live);
        const start=groups;
        for(let i=0;i<windows.length;i++){
          // A direct WASM caller can alternate a file batch with a live
          // take. The batch reuses the same GPU scratch allocation.
          if (i===14 && backend==='webgpu') {
            const other=FeatureExtractor.create(false);
            const segments=await engine.recognize([other.extract(pcm.slice(32000,96000))],decoder);
            for(const part of segments) part.free();
            other.free();
          }
          const [at,end,changed]=windows[i];
          const samples=pcm.slice(at,end);
          if(changed)samples[119265]+=.005;
          const before=kernels,bytes=parameters;
          const encoded=await engine.encode(bank.extract(samples));
          if (backend==='webgpu' && parameters-bytes!==(kernels-before)*256)
            throw Error('Unexpected parameter upload for one window: '+(parameters-bytes)+' bytes across '+(kernels-before)+' kernels');
          const projection=encoded.into_projection();
          const digest=await crypto.subtle.digest('SHA-256',projection.buffer);
          const actual=JSON.stringify([[...new Uint8Array(digest)],decoder.decode_projection(projection),
            [...decoder.take_frames()],[...decoder.take_margins()]]);
          if(!live)cases.push(actual);
          else if(cases[i]!==actual)throw Error('Live projection, tokens, frames or margins changed at '+i);
        }
        work.push(groups-start);
        engine.set_live(false);
        decoder.set_live(false);
        bank.free();
      }
      const original=engine.backend;
      if (backend==='webgpu') {
        // A growing preview on a lost device must produce a fresh CPU
        // projection on the same samples, even on the first retry.
        const bank=FeatureExtractor.create(true);
        engine.set_live(true);
        const warm=await engine.encode(bank.extract(pcm.subarray(0,51777)));
        warm.free();
        if (engine.backend!=='WebGPU') throw Error('Missing WebGPU before loss');
        const submit=GPUQueue.prototype.submit;
        GPUQueue.prototype.submit=function(...args) {
          submit.apply(this,args);
          GPUQueue.prototype.submit=submit;
          device.destroy();
        };
        const actual=[];
        const lengths=[58666,63123];
        for(const n of lengths) {
          const part=await engine.encode(bank.extract(pcm.subarray(0,n)));
          if(engine.backend!=='CPU' || !engine.fallback) throw Error('Missing CPU handoff');
          actual.push(part.into_projection());
        }
        engine.set_live(false);
        bank.free();
        const fresh=FeatureExtractor.create(false);
        for (const [i,n] of lengths.entries()) {
          const part=await engine.encode(fresh.extract(pcm.subarray(0,n)));
          const full=part.into_projection();
          if (full.length!==actual[i].length || full.some((v,j)=>!Object.is(v,actual[i][j])))
            throw Error('Device rows leaked into CPU projection');
        }
        fresh.free();
      }
      return {engine:original,cases:cases.length,work,afterLoss:engine.backend};
    } finally {
      decoder.free();
      engine.free();
    }
  },{backend,language,pack:spec(language)});
  console.log(browser.version(),language,report);
  assert.equal(report.engine.toLowerCase(),backend);
  if (backend==='webgpu') {
    assert.ok(report.work[1]<report.work[0],'a growing window repeated all GPU work');
    assert.equal(report.work[2],report.work[1],'reuse leaked between recordings');
  }
  assert.deepEqual(errors,[]);
} finally {await browser.close();server.close();}
