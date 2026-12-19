// Compare two built sites on the same recording, alternating their order.
// Pass a mono PCM16 WAV long enough to fill several batches (e.g. 300 s).
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {basename,resolve} from 'node:path';
import {chromium} from 'playwright';
import {recognitionOptions} from './recognition-options.mjs';
import {serve} from './serve.mjs';
import {spec,stubModel} from '../tests/pinned.mjs';

const [file, repeats='7']=process.argv.slice(2);
const {BASELINE_DIR,CANDIDATE_DIR='dist',CHROME_CHANNEL,LANGUAGE_CODE='ru',
  SEGMENT_DIR,BACKEND='webgpu'}=process.env;
const count=Number(repeats);
if (!BASELINE_DIR || !file || !Number.isInteger(count) || count<1 || count>30 ||
    !['webgpu','cpu'].includes(BACKEND))
  throw Error('Set BASELINE_DIR and pass a WAV and 1–30 pairs');
const {beam,dictionary}=await recognitionOptions(LANGUAGE_CODE);
// A segmentation experiment may change text and timing between builds. Save
// both outputs for scoring and still require that each build is deterministic.
if (SEGMENT_DIR) await mkdir(SEGMENT_DIR);
const fastOnly=process.argv.includes('--fast-only') || (SEGMENT_DIR && !process.argv.includes('--delays'));
const modes=fastOnly?['fast']:
  ['fast','stall','paced','bandwidth','mixed'];
const {server,url}=await serve(0,{directory:CANDIDATE_DIR});
const browser=await chromium.launch({channel:CHROME_CHANNEL,args:['--mute-audio']});
try {
  const p=await browser.newPage();
  if (process.env.TINYASR_MODELS_DIR) await stubModel(p,spec(LANGUAGE_CODE));
  await p.route(url+'bench',r=>r.fulfill({contentType:'text/html',body:'<input type="file">'}));
  // Same tab, origin, clock and model cache. Module URLs keep engines separate.
  await p.route(url+'control/**',async route=>{
    const name=basename(new URL(route.request().url()).pathname);
    assert.ok(/^[a-z0-9._-]+\.(js|wasm)$/i.test(name));
    const type=name.endsWith('.js')?'text/javascript':'application/wasm';
    await route.fulfill({contentType:type,body:await readFile(resolve(BASELINE_DIR,name))});
  });
  await p.goto(url+'bench');
  await p.locator('input').setInputFiles(file);
  await p.evaluate(async ({language,beam,dictionary,backend})=>{
    const engines={};
    for (const [tag,path] of [['before','./control/transcriber.js'],['after','./transcriber.js']]) {
      const {Transcriber}=await import(path);
      engines[tag]=new Transcriber({language,backend});
    }
    const source=document.querySelector('input').files[0];
    window.run=async ([variant,mode])=>{
      const f=new File([source],source.name,{type:source.type});
      const read=f.slice.bind(f);
      let delayed=0,released,firstWait,reads=0,bytes=0,pending=0,peak=0,linkFree=0;
      const available=[],shown=[],batches=new Map();
      const start=performance.now(),now=()=>performance.now()-start;
      f.slice=(from,to)=>{
        const block=read(from,to);
        const value=block.arrayBuffer.bind(block);
        block.arrayBuffer=async()=>{
          reads++;
          bytes+=block.size;
          peak=Math.max(peak,++pending);
          // Distinguish per-request delay from transfer time. The latter
          // must scale with bytes when comparing different read sizes.
          if (from>=2*1048576 && mode!=='fast' && (mode!=='stall' || !delayed)) {
            delayed++;
            firstWait??=now();
            const mib=block.size/1048576;
            let ms={stall:400,paced:45,bandwidth:0,mixed:15}[mode];
            if (mode==='bandwidth' || mode==='mixed') {
              const t=now();
              linkFree=Math.max(linkFree,t+ms)+mib*(mode==='mixed'?60:90);
              ms=linkFree-t;
            }
            await new Promise(r=>setTimeout(r,ms));
            released??=now();
          }
          try { return await value(); }
          finally { pending--; }
        };
        return block;
      };
      const r=await engines[variant].transcribe(f,{
        beam,dictionary,wordScores:true,signal:AbortSignal.timeout(300000),
        onWaveform(){ available.push(now()); },
        onProgress(e){
          if (e.type!=='segment') return;
          shown.push(now());
          batches.set(e.processedSeconds,(batches.get(e.processedSeconds)??0)+1);
        }
      });
      if (r.backend.toLowerCase()!==backend || !r.text || available.length!==shown.length || shown.length<2 ||
          (mode!=='fast' && !delayed)) throw Error('Invalid timing input');
      let cursor=0;
      for (const s of r.segments) {
        if (s.start!==cursor || !(s.end>s.start)) throw Error('Gap or overlap');
        for (const w of s.words) {
          if (!(cursor<=w.start && w.start<=w.end && w.end<=s.end)) throw Error('Word out of order');
          cursor=w.end;
        }
        cursor=s.end;
      }
      if (cursor!==r.duration || r.segments.length!==shown.length) throw Error('Incomplete result');
      const waits=shown.map((time,i)=>time-available[i]).sort((a,b)=>a-b);
      return {variant,mode,firstMs:shown[0],secondMs:shown[1],elapsedMs:r.totalMs,computeMs:r.computeMs,
        seconds:r.duration,windows:shown.length,p50:waits[Math.ceil(waits.length*.5)-1],
        p95:waits[Math.ceil(waits.length*.95)-1],p99:waits[Math.ceil(waits.length*.99)-1],
        reads,bytes,peak,delayed,batches:[...batches.values()],firstWait,released,
        beforeRelease:released && shown.filter(t=>t<released).length,
        output:JSON.stringify(r.segments)};
    };
    window.dispose=()=>Object.values(engines).forEach(e=>e.close());
  },{language:LANGUAGE_CODE,beam,dictionary,backend:BACKEND});
  const expected=new Map();
  for (let pair=0;pair<=count;pair++) {
    for (const mode of pair?(pair%2?modes:[...modes].reverse()):['fast']) {
      for (const side of pair%2?['before','after']:['after','before']) {
        const {output,...row}=await p.evaluate(args=>window.run(args),[side,mode]);
        const hash=createHash('sha256').update(output).digest('hex');
        const key=SEGMENT_DIR?side:'both';
        if (!expected.has(key)) {
          expected.set(key,hash);
          if (SEGMENT_DIR) await writeFile(resolve(SEGMENT_DIR,side+'.json'),output,{flag:'wx'});
        }
        assert.equal(hash,expected.get(key),'Text, confidence or timing changed');
        if (pair) console.log(JSON.stringify({pair,chrome:browser.version(),language:LANGUAGE_CODE,
          backend:BACKEND,beam,dictionary:dictionary.length,hash,...row}));
      }
    }
  }
  await p.evaluate(()=>window.dispose());
}finally{
  await browser.close();
  server.close();
}
