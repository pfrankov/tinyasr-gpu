// Hold back weights and the last range of a PCM16 file. A read may start
// speculatively, so only measure the stall after the CPU drains its input.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { archive, reply, spec, stubRanking, stubSpeakers, waitForResult } from './pinned.mjs';
import { silentMedia } from './silent.mjs';
import { processingRate } from '../web/export.js';

const {server,url} = await serve();
const browser = await chromium.launch({channel:process.env.CHROME_CHANNEL,args:['--mute-audio']});
try {
  const page = await browser.newPage({locale:'ru-RU',reducedMotion:'reduce'});
  const model = spec('ru');
  const body = await archive(model);
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(silentMedia);
  const hold = 900;
  let downloads = 0;
  await stubSpeakers(page);
  await stubRanking(page,'ru');
  await page.route(model.url,async route=>{
    downloads++;
    await delay(hold);
    await reply(route,body);
  });
  await page.goto(url);
  await page.locator('#backend').selectOption('cpu');
  await page.evaluate(async()=>{
    const {Transcriber} = await import('./transcriber.js');
    const run = Transcriber.prototype.transcribe;
    Transcriber.prototype.transcribe = async function(file, options) {
      const log = window.measurement = {idle:0, events:[], announcements:[], layout:[]};
      const phase = document.querySelector('#status [role=status]');
      new MutationObserver(() => log.announcements.push(phase.textContent))
        .observe(phase, {childList:true, subtree:true, characterData:true});
      const slice = file.slice.bind(file);
      const boundary = 1024 * 1024;
      const available = (boundary - 44) / (2 * 16000);
      const drained = Promise.withResolvers();
      file.slice = (start,end) => {
        const block = slice(start,end);
        const read = block.arrayBuffer.bind(block);
        block.arrayBuffer = async () => {
          if (start >= boundary) {
            await drained.promise;
            const before = performance.now();
            await new Promise(ok=>setTimeout(ok,220));
            log.idle += performance.now() - before;
          }
          return read();
        };
        return block;
      };
      const result = await run.call(this,file,{...options,onProgress(e) {
        options.onProgress(e);
        if (['download','ready','segment','transcribed'].includes(e.type) && log.layout.at(-1)?.phase!==e.type) {
          const panel = document.getElementById('timeline').getBoundingClientRect();
          const track = document.querySelector('.rail').getBoundingClientRect();
          log.layout.push({phase:e.type, top:panel.top, height:panel.height, railTop:track.top,
            transfer:document.getElementById('transfer').getClientRects().length>0,
            rate:document.getElementById('multiplier').getClientRects().length>0,
            received:document.getElementById('received').textContent});
        }
        if (e.type==='segment') {
          // Another stable file window needs 20 seconds plus 2 of lookahead.
          if (e.end + 22 > available) drained.resolve();
          log.events.push({time:e.computeMs, end:e.end, processed:e.processedSeconds,
            status:document.getElementById('status').textContent,
            position:document.getElementById('windowTime').textContent,
            fraction:document.getElementById('progress').value,
            speed:document.getElementById('factor').textContent});
        }
      }});
      const {duration,computeMs,elapsedMs,totalMs,cpuWorkers} = result;
      Object.assign(log,{duration,computeMs,elapsedMs,totalMs,cpuWorkers});
      return result;
    };
  });

  const wav = await readFile('tests/fixtures/ru.wav');
  const audio = Buffer.concat([wav.subarray(0,44), ...Array(9).fill(wav.subarray(44))]);
  audio.writeUInt32LE(audio.length-8,4);
  audio.writeUInt32LE(audio.length-44,40);
  await Promise.all([
    page.waitForRequest(model.url),
    page.locator('#audio').setInputFiles({name:'recording.wav',mimeType:'audio/wav',buffer:audio})
  ]);
  assert.ok(await page.locator('#multiplier').isHidden());
  await waitForResult(page, {timeout:120000});
  assert.ok(await page.locator('#notice').isHidden(),await page.locator('#notice').textContent());
  const log = await page.evaluate(()=>window.measurement);
  assert.equal(downloads,1);
  assert.equal(log.cpuWorkers,1);
  assert.deepEqual(log.layout.map(e=>[e.phase,e.transfer,e.rate]),[
    ['download',true,false],['ready',false,false],['segment',false,true],['transcribed',false,true]
  ]);
  assert.match(log.layout[0].received,/^\d+\s*%$/);
  for (const key of ['top','height','railTop']) {
    assert.equal(new Set(log.layout.map(e=>e[key])).size,1,key+' changed between download and playback');
  }
  assert.ok(log.events.length>=3);
  assert.ok(log.idle>=200);
  assert.ok(log.totalMs-log.elapsedMs>=hold-5);
  assert.ok(log.elapsedMs-log.computeMs>=log.idle-5);
  let previous = 0, lastSpeed = '';
  for (const e of log.events) {
    assert.ok(e.time>previous);
    assert.equal(e.processed,e.end);
    if (e.speed!==lastSpeed) assert.equal(e.speed,processingRate(e.end,e.time,'ru'));
    previous=e.time;
    lastSpeed=e.speed;
  }
  assert.ok(log.events[0].speed);
  assert.equal(log.announcements.filter(label=>label==='Распознаём').length,1);
  assert.ok(log.announcements.every(label=>!label.includes('%')));
  assert.match(log.events[0].status,/^Распознаём · \d+\s*%$/);
  assert.match(log.events[0].position,/^\d\d:\d\d \/ 00:48$/);
  assert.ok(log.events[0].fraction>0 && log.events[0].fraction<1);
  assert.equal(await page.locator('#windowTime').textContent(),'');
  assert.equal(previous,log.computeMs);
  assert.equal(await page.locator('#factor').textContent(),processingRate(log.duration,log.computeMs,'ru'));
  assert.equal(await page.locator('#audioAmount').innerText(),'48,6 с');
  const text = await page.locator('#modelTime').innerText();
  const [,amount,unit] = text.match(/^([\d,\s]+) (мс|с)$/);
  const displayedMs = Number(amount.trim().replace(',','.')) * (unit==='с'?1000:1);
  assert.ok(Math.abs(log.computeMs-displayedMs)<=5);
  assert.deepEqual(errors,[]);
  console.log('Delayed model and audio reads excluded from live and final speed',log);
} finally {
  await browser.close();
  server.close();
}
