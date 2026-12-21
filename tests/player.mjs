// Real ASR, Blob metadata and paused seeking. Play/pause events are simulated.
import { chromium, firefox, webkit } from 'playwright';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';
import { enDemo, ruDemo, spec, stubAppModels, waitForResult, offlineSearch } from './pinned.mjs';
import { silentMedia } from './silent.mjs';

const kind = ({ chromium, firefox, webkit })[process.env.BROWSER || 'chromium'];
const browser = await kind.launch(kind === chromium ? { channel:process.env.CHROME_CHANNEL, args:['--mute-audio'] } : {});
const { server, url } = await serve();
const problems = [];
const en = process.env.PAGE_LANGUAGE === 'en';
try {
  const page = await browser.newPage({ locale:en?'en-CA':'ru-RU', reducedMotion:'reduce', viewport:{width:1300,height:820} });
  page.setDefaultTimeout(30000);
  page.on('pageerror', e => problems.push(e.message));
  await page.addInitScript(silentMedia);
  const model = spec(en?'en':'ru');
  let downloads = 0;
  page.on('request', req => { if (req.url() === model.url) downloads++; });
  await stubAppModels(page, model);
  await offlineSearch(page, en?'en':'ru');
  await page.goto(process.env.STANDALONE ? pathToFileURL(resolve('target/instant-voice-to-text.html')).href : url);
  const el = id => page.locator('#' + id);
  const state = () => page.evaluate(() => {
    const a = document.getElementById('player');
    const text = document.getElementById('text');
    const target = text.querySelector('p.target');
    const word = text.querySelector('i.spoken');
    const box = text.getBoundingClientRect();
    const active = (word ?? target)?.getBoundingClientRect();
    return { nativePaused:previewOnly.isPaused(a), paused:a.paused, t:a.currentTime, duration:a.duration,
      playing:document.getElementById('timeline').classList.contains('playing'),
      position:document.getElementById('position').textContent,
      word:word?.textContent, stamp:target?.querySelector('time').textContent,
      visible:active && active.top>=box.top-1 && active.top<=box.bottom-1,
      top:text.scrollTop, scrollHeight:text.scrollHeight, h:text.clientHeight,
      height:document.documentElement.scrollHeight, width:document.documentElement.scrollWidth,
      y:window.scrollY, starts:previewOnly.starts, url:a.src };
  });
  const clock = async time => {
    await el('player').evaluate(async (media,t) => {
      if (!previewOnly.isPaused(media)) throw Error('Native media playing');
      if (media.currentTime !== t) {
        await new Promise(resolve => {
          media.addEventListener('seeked', resolve, {once:true});
          media.currentTime = t;
        });
      }
      media.dispatchEvent(new Event('timeupdate'));
    }, time);
    return state();
  };
  assert.equal(await el('language').inputValue(),en?'en':'ru');
  await el('example').click();
  await page.waitForFunction(() => !document.getElementById('play').disabled);
  await page.locator('#text p').first().waitFor({timeout:120000});
  const initial = await state();
  assert.equal(initial.nativePaused,true);
  assert.equal(initial.starts,0);
  assert.ok(initial.url.startsWith('blob:'));
  assert.ok(await page.locator('#text .stamp').first().isVisible());
  await page.locator('#text p').nth(12).waitFor({timeout:120000});
  assert.equal((await state()).top,0,'newly recognized text must not drag a paused reader down the page');
  await waitForResult(page, {timeout:600000});
  const ready = await state();
  console.log(browser.version(), 'metadata',ready.duration,'s, ASR',await el('length').textContent());
  assert.equal(ready.starts,0);
  assert.equal(ready.top,0);
  assert.equal(ready.y,0);
  assert.ok(ready.scrollHeight>ready.h*10);
  assert.equal(await el('length').textContent(),'01:00:00');
  assert.equal(await page.locator('#text p').count(),en?enDemo.rows:ruDemo.rows);
  assert.equal(await page.locator('#text time:visible').count(),en?enDemo.rows:ruDemo.rows);
  assert.ok(await page.locator('#text i').count()>7500);
  await el('play').click();
  assert.equal((await state()).nativePaused,true);
  assert.equal(await el('play').getAttribute('aria-label'),en?'Pause':'Пауза');
  await el('speed').selectOption('1.5');
  assert.equal(await el('player').evaluate(a=>a.playbackRate),1.5);
  const seen = new Set();
  for (const t of [.2,.5,.8,1.1,1.45,2,2.5,3.5]) {
    const s = await clock(t);
    assert.ok(s.nativePaused && !s.paused && s.playing);
    if (s.word) seen.add(s.word);
  }
  console.log('Opening words', [...seen]);
  assert.ok(seen.size>=3);
  const mid = await clock(1800.5);
  assert.equal(mid.position,'30:00');
  assert.ok(mid.visible && mid.top>2000 && mid.top<mid.scrollHeight-1500 && mid.y===0);
  await el('play').click();
  assert.ok((await state()).paused);
  await el('position').click();
  const jumpBox = await el('jump').boundingBox();
  const opener = await el('position').boundingBox();
  assert.ok(jumpBox.x>=opener.x-1 && jumpBox.y>=opener.y+opener.height);
  await el('jumpAt').fill('1:99');
  await el('jumpAt').press('Enter');
  assert.ok(await el('jumpError').isVisible());
  assert.equal((await state()).t,1800.5);
  await el('jumpAt').fill('1:00:01');
  await el('jumpAt').press('Enter');
  assert.match(await el('jumpError').textContent(),/01:00:00/);
  await el('jumpAt').press('Escape');
  assert.ok(await el('jump').isHidden());
  assert.equal((await state()).t,1800.5);
  await el('position').click();
  await el('jumpAt').fill('12:34');
  await el('jumpAt').press('Enter');
  await page.waitForFunction(() => !document.getElementById('player').seeking);
  const exact = await state();
  assert.equal(exact.position,'12:34');
  assert.ok(exact.t===754 && exact.paused && exact.nativePaused && exact.visible);
  await clock(1800.5);
  await el('forward').click();
  assert.equal((await state()).t,1810.5);
  await el('back').click();
  assert.equal((await state()).t,1800.5);
  await el('play').click();
  await el('text').evaluate(pane => {
    pane.dispatchEvent(new WheelEvent('wheel',{deltaY:-200,bubbles:true}));
    pane.scrollTop = 90;
  });
  assert.ok(await el('follow').isVisible());
  const later = await clock(1996.5);
  assert.equal(later.top,90);
  assert.equal(later.y,0);
  await el('follow').click();
  assert.ok((await state()).visible);
  await el('query').fill(en?'night':'Александр');
  await el('query').press('Enter');
  assert.equal((await state()).t,1996.5);
  assert.equal(await page.locator('mark.current').count(),1);
  await el('query').fill('');
  await el('play').click();
  const row = page.locator('#text p').nth(5);
  await row.locator('.stamp').click();
  const stamp = await state();
  assert.ok(stamp.paused && stamp.visible && stamp.t>45 && stamp.t<100);
  const word = row.locator('i').nth(5);
  const wordText = await word.textContent();
  await word.click();
  await page.waitForFunction(() => !document.getElementById('player').seeking);
  const jumped = await state();
  assert.ok(jumped.t>stamp.t && jumped.paused && jumped.nativePaused);
  assert.equal(jumped.word,wordText);
  const seek = el('seek');
  // A single pixel in this hour can be several seconds. Request the exact
  // zero boundary, then check a real hover against the middle paragraph.
  await seek.dispatchEvent('pointermove', {clientX:0});
  assert.equal(await el('previewTime').textContent(), '00:00');
  assert.match(await el('previewWords').textContent(), en?/^It was a wonderful/:/^Отчего это/);
  await seek.hover();
  const excerpt = await el('previewWords').textContent();
  assert.ok(excerpt.length && (await el('text').textContent()).includes(excerpt));
  assert.match(await el('previewTime').textContent(), /^(29:5[0-9]|30:0[0-9])$/);
  assert.equal((await state()).t,jumped.t);
  await seek.evaluate(s => {
    s.value = 1080.75;
    s.dispatchEvent(new Event('input'));
    s.dispatchEvent(new Event('change'));
  });
  assert.equal((await state()).t,1080.75);
  await el('text').focus();
  const beforePage = await state();
  await page.keyboard.press('Space');
  const paged = await state();
  assert.ok(paged.paused, 'Space in the transcript scrolls without starting audio');
  // With reduced motion the keyboard scroll must be finished before returning
  // to the current phrase. A pending native scroll can undo a seek on resize.
  assert.ok(paged.top - beforePage.top >= paged.h / 2, 'Page did not advance immediately');
  await el('follow').waitFor();
  // On macOS, WebKit uses Option+Tab to include buttons in keyboard traversal.
  const allControls = kind === webkit && process.platform === 'darwin';
  await el('text').press(allControls ? 'Alt+Shift+Tab' : 'Shift+Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'follow');
  await el('follow').click();
  assert.equal(await page.locator('.stamp[tabindex="0"]').count(),1);
  await el('filename').focus();
  await page.keyboard.press('Space');
  assert.equal((await state()).playing,true);
  for (const [width,height] of [[1366,840],[1024,700],[844,390],[756,754],[541,800],[390,844],[320,568]]) {
    await page.setViewportSize({width,height});
    const out = await clock(width+.25);
    assert.ok(out.nativePaused && out.visible && out.h>130 && out.y===0 &&
      out.height<=height+1 && out.width<=width+1, JSON.stringify({width,height,...out}));
    const boxes = await page.evaluate(() => ['play','seek','save','copy','again'].map(id => {
      const b=document.getElementById(id).getBoundingClientRect();
      return [id, b.left>=0 && b.top>=0 && b.bottom<=innerHeight && b.right<=innerWidth && b.height>0 && b.width>0];
    }));
    assert.ok(boxes.every(([,fits])=>fits),JSON.stringify({width,boxes}));
    assert.ok(await page.locator('p.target .stamp').isVisible());
    assert.equal(await page.locator('.stamp[tabindex="0"]').count(),1);
  }
  const last = await clock(3599.5);
  assert.ok(last.visible && last.y===0);
  assert.equal(last.stamp,en?enDemo.last:ruDemo.last);
  assert.equal(last.position,'59:59');
  await el('player').evaluate(a=>{a.pause();a.dispatchEvent(new Event('ended'));});
  assert.equal((await state()).playing,false);
  assert.equal((await state()).position,'01:00:00');
  await el('play').click();
  assert.equal((await state()).position,'00:00');
  await el('again').click();
  assert.ok(await page.evaluate(src => previewOnly.revoked.includes(src),initial.url));
  assert.equal(await el('player').getAttribute('src'), null);
  assert.equal(await page.locator('#text p').count(),0);

  await page.setViewportSize({width:1100,height:750});
  // A manual recording choice only changes the recognizer. RU and EN use
  // different slots of the already saved package, even after a complete file.
  await el('language').selectOption('ru');
  assert.equal(await el('bookTitle').textContent(),ruDemo.title);
  assert.equal(await el('language').getAttribute('title'),en?'Russian':'Русский');
  await el('audio').setInputFiles('tests/fixtures/ru.wav');
  await waitForResult(page);
  assert.match(await el('text').textContent(),/Стоит уделить полчаса/);
  assert.equal(await el('text').getAttribute('lang'),'ru');
  assert.equal(await page.locator('html').getAttribute('lang'),en?'en':'ru');
  assert.equal(downloads,1);
  const local = await state();
  assert.ok(local.nativePaused && local.paused && local.url!==initial.url && local.duration<6);
  await page.evaluate(()=>{previewOnly.denied=true;});
  await el('play').click();
  await el('playError').waitFor();
  assert.match(await el('playError').textContent(),en?/Check browser permissions/:/Проверьте разрешения/);
  assert.equal((await state()).playing,false);
  await page.evaluate(()=>{previewOnly.denied=false;});
  await el('play').click();
  assert.equal((await state()).playing,true);
  await el('player').evaluate(a=>{a.pause();a.dispatchEvent(new Event('error'));});
  assert.ok(await el('play').isDisabled() && await el('save').isEnabled());
  assert.match(await el('playError').textContent(),en?/can’t play this format/:/воспроизвести этот формат/);
  await el('again').click();
  assert.equal(await el('language').inputValue(),'ru');
  assert.equal(await el('play').getAttribute('aria-label'),en?'Play':'Воспроизвести');
  assert.deepEqual(problems,[]);
  console.log('Paused seeks, simulated controls, word timing, manual scroll, follow, viewport, reset and failures passed.');
} finally {
  await browser.close();
  server.close();
}
