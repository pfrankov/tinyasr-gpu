import { strings } from './i18n.js';
import { clock, parseTime } from './export.js';
import { atTime } from './timing.js';

const $ = id => document.getElementById(id);
const clamp = (n, max) => Math.max(0, Math.min(n, max));

// Both layers are painted only when new audio arrives, the theme changes
// or the track is resized. Playback advances a clip over the second layer.
function drawWave(windows, duration) {
  const wave = $('profile');
  const w = wave.clientWidth, h = wave.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(2, devicePixelRatio);
  const bins = Math.max(1, Math.floor(w / 3.25));
  const levels = new Float32Array(bins);
  const sums = new Float32Array(bins);
  const counts = new Uint32Array(bins);
  // The same plot should stay legible for five seconds and for five hours.
  // Spread short samples across their bins. Mix peak and mean on long files
  // so a single consonant does not mask the dynamics of the entire interval.
  for (const { start, end, levels: source } of windows) {
    for (let i = 0; i < source.length; i++) {
      const first = Math.floor((start + i / 10) / duration * bins);
      const after = Math.ceil(Math.min(end, start + (i + 1) / 10) / duration * bins);
      for (let bin = first; bin < after && bin < bins; bin++) {
        levels[bin] = Math.max(source[i], levels[bin]);
        sums[bin] += source[i];
        counts[bin]++;
      }
    }
  }
  let bottom = 255, top = 0;
  for (let i = 0; i < bins; i++) {
    if (!counts[i]) continue;
    levels[i] = levels[i] * .48 + sums[i] / counts[i] * .52;
    bottom = Math.min(bottom, levels[i]);
    top = Math.max(top, levels[i]);
  }
  const floor = bottom * .75;
  const range = Math.max(1, top - floor);
  const bars = new Path2D();
  for (let i = 0; i < bins; i++) {
    const height = Math.max(2, (levels[i] - floor) / range * (h - 5));
    bars.roundRect((i + .5) * w / bins - 1, (h - height) / 2, 2, height, 1);
  }
  for (const canvas of [wave, $('elapsed')]) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    const ink = ctx.createLinearGradient(0, 0, w, 0);
    const colors = getComputedStyle(canvas);
    ink.addColorStop(0, colors.color);
    ink.addColorStop(.58, colors.borderLeftColor);
    ink.addColorStop(1, colors.borderRightColor);
    ctx.fillStyle = ink;
    ctx.fill(bars);
  }
}

export function initPlayer(onPosition, adjacent, excerpt) {
  const media = $('player');
  const play = $('play');
  const rail = document.querySelector('.rail');
  const seek = $('seek');
  const clockButton = $('position');
  const jump = $('jump');
  const jumpAt = $('jumpAt');
  const jumpError = $('jumpError');
  const error = $('playError');
  const timeline = $('timeline');
  const meter = Array.from(document.querySelectorAll('.meter i'));
  const controls = [play, $('back'), $('forward'), $('speed')];
  let url, duration = 0, total = 0, position = 0, lastLabel;
  let pendingSeek;
  let beat, playing = false, frame = 0, previous = 0, paintTimer, dragging = false;
  let windows = [];

  const paint = () => drawWave(windows, duration);
  new ResizeObserver(paint).observe(rail);

  function indicate(t, action = 'tick') {
    position = clamp(t, duration);
    const label = clock(position);
    if (lastLabel !== label) {
      $('timeLabel').textContent = label;
      clockButton.setAttribute('aria-label', strings.goTo + ' · ' + label);
      seek.setAttribute('aria-valuetext', label + strings.of + clock(duration));
      lastLabel = label;
    }
    seek.value = position;
    rail.style.setProperty('--played', (duration ? 100 * position / duration : 0) + '%');
    if (playing) {
      const part = atTime(windows, position);
      const index = part ? Math.floor((position - part.start) * 10) : 0;
      const sample = Math.floor(t * 10);
      if (sample !== beat) {
        beat = sample;
        for (let i = 0; i < meter.length; i++) {
          const amplitude = part?.levels[Math.max(0, index - i)] ?? 0;
          const level = Math.min(1, .12 + amplitude / 176);
          meter[i].style.setProperty('--level', level);
          if (i === 0) play.style.setProperty('--energy', level);
        }
      }
    }
    onPosition(position, action);
  }

  // Some containers have inaccurate browser metadata. Use the decoded
  // sample count as soon as it is known, never scale word times by a ratio.
  function updateDuration() {
    const d = total || (Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0);
    const next = Math.max(d, windows.at(-1)?.end ?? 0);
    if (duration === next) return;
    duration = next;
    clockButton.disabled = seek.disabled = !duration;
    seek.max = duration || 1;
    $('length').textContent = duration ? clock(duration) : '—:—';
    lastLabel = null;
    indicate(position);
  }

  function seekTo(t) {
    if (!duration) return;
    const seconds = clamp(t, duration);
    if (!media.error && url) media.currentTime = seconds;
    if (!url) pendingSeek = seconds;
    indicate(seconds, 'seek');
  }

  // Use the actual viewport, including the space left by a phone keyboard.
  function placeJump() {
    if (!jump.matches(':popover-open')) return;
    const {left,top,bottom} = clockButton.getBoundingClientRect();
    const view = window.visualViewport;
    const start = (view?.offsetTop ?? 0) + 8;
    const end = start + (view?.height ?? innerHeight) - 16;
    const height = jump.offsetHeight;
    const y = bottom + 8 + height <= end ? bottom + 8 : top - height - 8;
    jump.style.top = Math.max(start,Math.min(y,end - height)) + 'px';
    jump.style.left = Math.max(12,Math.min(left, innerWidth - jump.offsetWidth - 12)) + 'px';
  }
  function clearTimeError() {
    jumpError.hidden = true;
    jumpAt.removeAttribute('aria-invalid');
  }
  jump.onbeforetoggle = event => {
    if (event.newState !== 'open') return;
    clearTimeError();
    jumpAt.value = clock(position);
    // A toggle event can arrive after the first paint.
    requestAnimationFrame(placeJump);
  };
  jumpAt.onfocus = () => {
    placeJump();
    jumpAt.select();
  };
  window.addEventListener('resize', placeJump);
  window.visualViewport?.addEventListener('resize',placeJump);
  jumpAt.oninput = clearTimeError;
  jump.onsubmit = event => {
    event.preventDefault();
    const t = parseTime(jumpAt.value);
    if (t === null || t > duration) {
      jumpError.textContent = t === null ? strings.invalidTime : strings.pastEnd(clock(duration));
      jumpError.hidden = false;
      jumpAt.setAttribute('aria-invalid','true');
      jumpAt.focus();
      placeJump();
      return;
    }
    jump.hidePopover();
    clockButton.focus({preventScroll:true});
    seekTo(t);
  };

  function tick(now) {
    if (!playing || document.hidden) return;
    if (!dragging && now - previous >= 32) {
      previous = now;
      indicate(media.currentTime);
    }
    frame = requestAnimationFrame(tick);
  }

  function setPlaying(value) {
    playing = value;
    beat = null;
    timeline.classList.toggle('playing', playing);
    play.title = playing ? strings.pause : strings.play;
    play.setAttribute('aria-label', play.title);
    cancelAnimationFrame(frame);
    if (playing) {
      indicate(media.currentTime, 'play');
      frame = requestAnimationFrame(tick);
    }
  }

  function unavailable() {
    if (!url) return;
    setPlaying(false);
    controls.forEach(b => { b.disabled = true; });
    error.textContent = strings.playbackFormat;
    error.hidden = false;
  }

  play.onclick = async () => {
    if (!media.paused) return media.pause();
    error.hidden = true;
    if (media.ended || (duration && position >= duration)) seekTo(0);
    const source = url;
    try {
      await media.play();
    } catch (e) {
      if (url !== source || e.name === 'AbortError') return;
      if (e.name === 'NotSupportedError') return unavailable();
      setPlaying(false);
      error.textContent = strings.playbackError;
      error.hidden = false;
    }
  };
  $('speed').onchange = () => { media.playbackRate = Number($('speed').value); };
  $('back').onclick = () => seekTo(position - 10);
  $('forward').onclick = () => seekTo(position + 10);
  media.onplay = () => setPlaying(true);
  media.onpause = () => setPlaying(false);
  media.onended = () => { setPlaying(false); indicate(duration, 'ended'); };
  media.onloadedmetadata = () => {
    controls.forEach(b => { b.disabled = false; });
    media.playbackRate = Number($('speed').value);
    updateDuration();
    if (pendingSeek != null) {
      seekTo(pendingSeek);
      pendingSeek = null;
    }
  };
  media.ondurationchange = () => { if (url) updateDuration(); };
  media.onerror = unavailable;
  media.onseeked = media.ontimeupdate = () => {
    if (url && !dragging && !media.seeking && !media.error && !media.ended) indicate(media.currentTime);
  };
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame);
    if (playing && !document.hidden) frame = requestAnimationFrame(tick);
  });
  document.addEventListener('keydown', event => {
    if (!url || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey ||
        event.target.closest('#text,input,button,select,textarea,[contenteditable]')) return;
    if (event.code === 'Space') {
      event.preventDefault();
      if (!event.repeat) play.click();
    }
  });

  function preview(t) {
    const box = rail.getBoundingClientRect();
    const half = Math.min(146, innerWidth * .42) + 9;
    const center = box.left + box.width * t / duration;
    $('hoverTime').style.left = Math.max(half, Math.min(innerWidth - half, center)) - box.left + 'px';
    $('previewTime').textContent = clock(t);
    $('previewWords').textContent = excerpt(t);
  }
  seek.onkeydown = event => {
    const next = adjacent(position, event.key);
    if (next == null) return;
    event.preventDefault();
    seekTo(next);
  };
  seek.oninput = () => {
    dragging = true;
    preview(Number(seek.value));
    indicate(Number(seek.value), 'seek');
  };
  seek.onchange = () => {
    dragging = false;
    seekTo(Number(seek.value));
  };
  seek.onpointercancel = () => {
    dragging = false;
    indicate(media.currentTime, 'seek');
  };
  seek.onpointermove = event => {
    if (!duration) return;
    const box = rail.getBoundingClientRect();
    const x = clamp(event.clientX - box.left, box.width);
    preview(duration * x / box.width);
  };

  function reset() {
    if (jump.matches(':popover-open')) jump.hidePopover();
    clearTimeout(paintTimer);
    paintTimer = null;
    cancelAnimationFrame(frame);
    setPlaying(false);
    if (url) {
      media.pause();
      media.removeAttribute('src');
      media.load();
      URL.revokeObjectURL(url);
      url = null;
    }
    windows = [];
    pendingSeek = null;
    total = position = duration = 0;
    lastLabel = null;
    dragging = false;
    controls.forEach(b => { b.disabled = true; });
    error.hidden = clockButton.disabled = seek.disabled = true;
    $('length').textContent = '—:—';
    $('previewTime').textContent = $('previewWords').textContent = '';
    indicate(0);
    paint();
  }

  return {
    paint, reset, seekTo,
    open(file) {
      url = URL.createObjectURL(file);
      media.src = url;
    },
    duration(seconds) {
      total = seconds || 0;
      updateDuration();
    },
    add(part) {
      windows.push(part);
      updateDuration();
      if (!paintTimer) paintTimer = setTimeout(() => { paintTimer = null; paint(); }, 100);
    },
    finish(seconds) {
      total = seconds || total;
      updateDuration();
      clearTimeout(paintTimer);
      paintTimer = null;
      paint();
    }
  };
}
