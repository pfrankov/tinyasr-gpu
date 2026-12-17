import { diarize, labelSpeakers, speakerModelState, forgetSpeakerModels } from './transcriber.js';
import { replaceTranscript, renameSpeaker, visitSpeaker } from './reader.js';
import { clock, processingRate } from './export.js';
import { strings, ui } from './i18n.js';
import { maxSpeakers as speakerLimit } from './speaker-groups.js';

const $ = id => document.getElementById(id);
const action = $('diarize'),
  panel = $('speakers'),
  count = $('speakerCount');
const list = $('speakerList'),
  visible = $('showSpeakers');
const forget = $('forgetSpeakers');
const turn = $('turnSpeaker');
const percent = value => Math.min(100, Math.floor(100 * value)) + '%';

export function initSpeakers(releaseEngine, updateText) {
  let file, original, report, controller, labeled, selected;
  let roster = [];
  // Regrouping can change the meaning of any speaker number. Keep names per
  // grouping, even when the user switches back to the automatic result.
  const names = new Map();
  const corrections = new Map();
  const label = id => names.get(count.value)?.get(id) || strings.speaker(id);

  function caption(title, full, short = full) {
    action.title = title;
    action.setAttribute('aria-label', title);
    $('speakerAction').textContent = full;
    $('speakerShort').textContent = short;
  }

  function idle() {
    caption(strings.labelSpeakers, strings.labelSpeakers, strings.speakers);
    action.querySelector('use').setAttribute('href', '#icon-people');
    action.title = strings.speakerInfo;
    action.removeAttribute('data-state');
    action.style.removeProperty('--progress');
    action.removeAttribute('popovertarget');
    action.setAttribute('aria-describedby', 'speakerInfo');
    $('speakerStatus').textContent = '';
  }

  function suspend() {
    if (panel.matches(':popover-open')) panel.hidePopover();
    if (controller) {
      controller.abort();
      controller = null;
      idle();
    }
    action.disabled = true;
  }

  function reset() {
    suspend();
    file = original = report = labeled = null;
    names.clear();
    corrections.clear();
    roster = [];
    clearSelection();
    count.replaceChildren();
    list.replaceChildren();
    visible.checked = true;
    action.hidden = true;
    idle();
  }

  function render() {
    const parts = visible.checked ? labeled : original;
    replaceTranscript(parts, edit);
    updateText(parts);
  }
  visible.onchange = render;

  function position() {
    if (!panel.matches(':popover-open')) return;
    const box = action.getBoundingClientRect();
    const space = innerHeight - box.bottom - 18;
    panel.style.maxHeight = Math.min(innerHeight - 20, Math.max(360, space)) + 'px';
    const left = box.left + (box.width - panel.offsetWidth) / 2;
    panel.style.left = Math.max(10, Math.min(innerWidth - panel.offsetWidth - 10, left)) + 'px';
    panel.style.top = Math.max(10, Math.min(innerHeight - panel.offsetHeight - 10, box.bottom + 8)) + 'px';
  }
  function clearSelection() {
    selected = null;
    $('turnEdit').hidden = true;
    turn.replaceChildren();
  }
  panel.onbeforetoggle = e => {
    if (e.newState === 'closed') clearSelection();
    else requestAnimationFrame(position);
  };
  addEventListener('resize', position);

  function edit(part) {
    selected = labeled.indexOf(part);
    $('turnEdit').hidden = false;
    $('turnEdit').querySelector('span').textContent = strings.turnAt(clock(part.start));
    turn.replaceChildren(...roster.map(id => new Option(label(id), id)));
    if (roster.length < speakerLimit) turn.add(new Option(strings.newSpeaker, 'new'));
    turn.value = part.speaker;
    panel.showPopover();
    position();
    turn.focus({ preventScroll: true });
    list.querySelector('[data-id="' + part.speaker + '"]').scrollIntoView({ block: 'nearest' });
  }

  turn.onchange = () => {
    const adding = turn.value === 'new';
    let id = Number(turn.value);
    if (adding) {
      id = 1;
      while (roster.includes(id)) id++;
      names.get(count.value)?.delete(id);
    }
    if (!corrections.has(count.value)) corrections.set(count.value, new Map());
    corrections.get(count.value).set(selected, id);
    if (adding) clearSelection();
    else panel.hidePopover();
    layout();
    if (adding) list.querySelector('[data-id="' + id + '"]').focus();
  };

  function field(id, first) {
    const row = document.createElement('div');
    row.style.setProperty('--voice', id - 1);
    const input = document.createElement('input');
    input.dataset.id = id;
    input.autocomplete = 'off';
    input.maxLength = 48;
    input.dir = 'auto';
    input.placeholder = strings.speaker(id);
    input.setAttribute('aria-label', strings.renameSpeaker(input.placeholder));
    input.value = names.get(count.value)?.get(id) || '';
    const seek = document.createElement('button');
    seek.textContent = clock(first);
    const describe = () => {
      seek.title = strings.firstTurn(label(id), seek.textContent);
      seek.setAttribute('aria-label', seek.title);
    };
    describe();
    seek.onclick = () => {
      panel.hidePopover();
      visitSpeaker(first);
    };
    input.oninput = () => {
      if (!names.has(count.value)) names.set(count.value, new Map());
      names.get(count.value).set(id, input.value.trim());
      const name = label(id);
      describe();
      const option = turn.querySelector('[value="' + id + '"]');
      if (option) option.text = name;
      for (const row of labeled) if (row.speaker === id) row.speakerName = name;
      if (visible.checked) {
        renameSpeaker(id, name);
        updateText(labeled);
      }
    };
    input.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        panel.hidePopover();
        action.focus({ preventScroll: true });
      }
    };
    row.append(input, seek);
    return row;
  }

  function layout() {
    const { turns } = count.value ? report.regroup(Number(count.value)) : report;
    labeled = labelSpeakers(original, turns);
    for (const [index, id] of corrections.get(count.value) ?? []) labeled[index].speaker = id;
    const first = new Map();
    for (const part of labeled) {
      if (!part.speaker) continue;
      part.speakerName = label(part.speaker);
      if (!first.has(part.speaker)) first.set(part.speaker, part.start);
    }
    // A backchannel may have activity but no independently recognized word.
    for (const turn of turns) if (!first.has(turn.speaker)) first.set(turn.speaker, turn.start);
    roster = [...first.keys()].sort((a, b) => a - b);
    list.replaceChildren(...roster.map(id => field(id, first.get(id))));
    list.scrollTop = 0;
    const summary = strings.detected(roster.length);
    $('speakerTitle').textContent = strings.participants + ' · ' + roster.length;
    caption(summary + ' · ' + strings.editSpeakers, summary);
    $('speakerStatus').textContent = summary;
    render();
    position();
  }
  count.onchange = () => {
    clearSelection();
    layout();
  };

  function progress(data) {
    let fraction = 0,
      text = strings.detecting;
    if (data.type === 'download') {
      fraction = data.loaded / data.total;
      text = strings.speakerLoading;
    } else if (data.type === 'loading') text = strings.loading;
    else if (data.type === 'analyzing' && data.total) fraction = data.processedSeconds / data.total;
    else if (data.type === 'grouping') fraction = 1;
    const value = fraction ? percent(fraction) : '';
    caption(strings.cancelSpeakers + ' · ' + text + ' ' + value, text + ' ' + value, value || strings.cancel);
    action.style.setProperty('--progress', value || '0%');
    if ($('speakerStatus').textContent !== text) $('speakerStatus').textContent = text;
  }

  action.onclick = async () => {
    if (report) return; // The native popover handles open, light dismiss and Escape.
    if (controller) return controller.abort();
    const request = (controller = new AbortController());
    const { signal } = request;
    $('notice').hidden = true;
    releaseEngine();
    action.dataset.state = 'busy';
    action.querySelector('use').setAttribute('href', '#icon-close');
    progress({ type: 'loading' });
    let loading = true;
    try {
      const result = await diarize(file, {
        backend: $('backend').value,
        signal,
        onProgress(data) {
          if (signal.aborted) return;
          if (data.type === 'loading') loading = false;
          progress(data);
        }
      });
      signal.throwIfAborted();
      if (!result.speakerCount) {
        $('notice').textContent = strings.noSpeakers;
        $('notice').hidden = false;
        return;
      }
      report = result;
      const { computeMs, duration, backend, speakerCount, maxSpeakers } = report;
      count.replaceChildren(new Option(strings.auto + ' (' + speakerCount + ')', ''));
      for (let i = 1; i <= maxSpeakers; i++) count.add(new Option(String(i)));
      $('speakerTiming').textContent = [
        strings.speakerTime(computeMs),
        processingRate(duration, computeMs, ui),
        backend
      ]
        .filter(Boolean)
        .join(' · ');
      action.dataset.state = 'ready';
      action.querySelector('use').setAttribute('href', '#icon-people');
      action.setAttribute('popovertarget', panel.id);
      action.setAttribute('aria-describedby', 'speakerTiming');
      layout();
      file = null;
    } catch (error) {
      if (signal.aborted) return;
      report = null;
      $('notice').textContent =
        loading && /fetch|model|sha-256|network|load|download|timeout/i.test(error.message)
          ? strings.speakerDownload
          : strings.speakerFailure;
      $('notice').hidden = false;
    } finally {
      if (controller === request) {
        controller = null;
        if (!report) idle();
      }
    }
  };

  const details = forget.closest('details');
  async function refreshCache() {
    if (details.open) forget.hidden = (await speakerModelState()) === 'missing';
  }
  details.addEventListener('toggle', refreshCache);
  forget.onclick = async () => {
    forget.disabled = true;
    try {
      await forgetSpeakerModels();
      await refreshCache();
    } catch {
      $('problem').hidden = false;
      $('problem').textContent = strings.forgetError;
    } finally {
      forget.disabled = false;
    }
  };

  return {
    ready(blob, parts) {
      file = blob;
      original = parts;
      action.hidden = action.disabled = false;
      idle();
    },
    reset,
    suspend,
    resume() {
      action.disabled = !file && !report;
    },
    refreshCache
  };
}
