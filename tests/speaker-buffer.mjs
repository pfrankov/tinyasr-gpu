// Hold both speaker files past the point where the 64 MiB queue fills.
// Compare the delayed, local reread with the ordinary shared audio stream.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { serve } from '../scripts/serve.mjs';
import { enDemo, reply, spec, stubModel, voiceWeights, waitForResult } from './pinned.mjs';
import { voiceModels } from '../web/voice-models.js';
import { rankModelFor } from '../web/rank-models.js';

const standalone = process.argv.includes('--standalone');
const samples = process.argv.slice(2).filter(arg => arg !== '--standalone');
const site = standalone ? {url:pathToFileURL(resolve('target/instant-voice-to-text.html')).href}
  : await serve(0,{directory:process.env.CANDIDATE_DIR});
const kind = {chromium,firefox,webkit}[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(kind === chromium ? {channel:process.env.CHROME_CHANNEL,args:['--mute-audio']} : {});
const speech = spec('en');
const recordings = samples.length ? samples : ['web/example-en.opus'];

async function check(file) {
  const page = await browser.newPage({locale:'en-US',reducedMotion:'reduce'});
  const release = Promise.withResolvers();
  const error = [], requests = [];
  const get = id => page.locator('#'+id);
  page.on('pageerror',e=>error.push(e.message));
  page.on('request',r=>{ if (r.url().startsWith('https://')) requests.push(r.url()); });
  await page.addInitScript(() => {
    Object.defineProperty(navigator,'deviceMemory',{value:4});
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => create(blob.type.includes('javascript')
      ? new Blob(["Object.defineProperty(navigator,'deviceMemory',{value:4});\n",blob],{type:blob.type})
      : blob);
    window.rereads = 0;
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message',({data})=>{ if(data.type==='voice-source') rereads++; });
      }
    };
  });
  try {
    await stubModel(page,speech);
    for (const model of voiceModels) {
      const bytes = await voiceWeights(model);
      await page.route(model.url,async route => {
        await release.promise;
        await reply(route,bytes);
      });
    }
    await page.goto(site.url);
    const load = () => get('audio').setInputFiles(file);
    const rows = () => page.locator('#text p').evaluateAll(items=>items.map(p=>[
      p.querySelector('time').dateTime,p.querySelector('bdi').textContent,
      p.querySelector('.speaker-name')?.dataset.speaker
    ]));
    await load();
    await get('again').waitFor({timeout:30000});
    assert.ok(await get('voiceWork').isVisible(),'All text must be ready while downloads are pending');
    assert.equal(await page.evaluate(()=>rereads),0);
    assert.ok(await get('save').isEnabled());
    const plain = await rows();
    release.resolve();
    await waitForResult(page,{timeout:90000});
    assert.ok(await get('notice').isHidden(),await get('notice').innerText());
    assert.equal(await page.evaluate(()=>rereads),1);
    assert.ok(await get('manageSpeakers').isVisible());
    const delayed = await rows();
    if (!samples.length) {
      assert.equal(plain.length,enDemo.rows-1);
      assert.equal(delayed.length,enDemo.rows);
    }
    await get('again').click();
    await get('browse').waitFor();
    await load();
    await waitForResult(page,{timeout:90000});
    assert.ok(await get('notice').isHidden());
    assert.equal(await page.evaluate(()=>rereads),1,'Warm workers should share decoded audio');
    assert.deepEqual(await rows(),delayed);
    assert.deepEqual(requests.sort(),[speech.url,rankModelFor('en').url,...voiceModels.map(f=>f.url)].sort());
    assert.deepEqual(error,[]);
    console.log(file,delayed.length,createHash('sha256').update(JSON.stringify(delayed)).digest('hex'));
  } finally {
    release.resolve();
    await page.close();
  }
}

try {
  for (const file of recordings) await check(file);
} finally {
  await browser.close();
  site.server?.close();
}
