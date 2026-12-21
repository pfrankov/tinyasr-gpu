# Personal dictionary and word review

[Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/) · [JavaScript](#javascript) · [Measurements](#browser-measurements) · [Run the checks](#reproduce-the-accuracy-checks)

## Use the dictionary

Open **Dictionary** in the header. On a phone, tap the book icon. Save one preferred spelling per line. Separate optional pronunciations with `|`.

```text
Ada Lovelace
GitHub | git hub | гитхаб
WebGPU | web gee pee you | веб джи пи ю
C++ | see plus plus | си плюс плюс
```

The next transcription or **Improve** pass automatically uses the saved terms. The app shares this list across all 94 recording languages and variants. No extra checkpoint is needed. The decoder compiles the list once per configuration into a sparse tree of token sequences. It gives a small temporary bonus to a matching prefix and withdraws it if the match breaks. A longer phrase or a distinctive spelling such as `PostgreSQL` can receive a stronger hint. Only tokens available to the selected checkpoint can be emitted.

Ordinary words follow the case of each occurrence. Entering `Небо` preserves `небо` inside a sentence and `НЕБО` in capitals. The decoder distinguishes `е` from `ё` and gives short everyday words a smaller bonus. A distinctive spelling such as `GitHub`, `NASA` or `iOS` keeps its own capitalization.

A spoken variant offers a suggestion. For instance, `CUDA | куда` lets a Russian speaker decide whether the word means the technology or the ordinary question “where?”. Add expected grammatical forms on separate lines. For a term that the model cannot spell, add a pronunciation in the recording language.

### Automatic corrections

At the end of a complete pass, the app compares uncertain words with confident spellings from the entire recording. A later mention can fix an earlier mistake. This step uses the scores already returned by the recognizer and needs no additional model or audio pass. For instance, the English example contains a weak `Putersburg` at 41:19. Repeated clear mentions of `Petersburg` supply the spelling in the finished document, search and TXT.

The app applies strong matches without a prompt. A correction teaches it the preferred spelling for that recording language. Usually that spelling also guides the decoder. The earlier hearing helps evaluate a close call when the word recurs. Clear readings and manual edits take priority.

Accents can distinguish two real words. When a saved correction changes only a diacritic, the app lets the model score the audio first. The dictionary then checks whether the proposed spelling change is at or next to the weak part of the word. For example, changing `Нёбо` to `Небо` can correct a weak `светлое нёбо` to `светлое небо` while preserving a clearly spoken `мягкое нёбо`.

The following safeguards apply to spellings inferred from other words in a recording.

- A potential spelling change must explain the letters where the model hesitated. The app checks a single insertion, deletion, substitution or adjacent transposition. A competing spelling, a confident occurrence of the original or a personal rule can block the change.
- Automatic spelling changes require a narrow score gap of at most 0.5 at the disputed position. The app looks for at least three distinct mentions with gaps of 3 or higher, including a clear occurrence at 4 or higher. A name of at least eight characters can also qualify through three matching capitalized mentions inside sentences, each with a margin of at least 3. For technical terms and ordinary words two particularly clear mentions can suffice. An explicitly supplied technical spelling can also qualify. Distinctive capitalization such as `GitHub` can be restored on a close decision.
- Short names, different initials and ambiguous endings need more caution. Ordinary words also need matching neighbours in the current recording. Weaker matches appear in the word editor as suggestions. **Review** visits suggestions first. The editor shows whether a spelling came from this recording, earlier recordings or your dictionary.

These are heuristics. Two people can have similar names and a repeated spelling can still be wrong. The automatic list never becomes a set of unconditional replacement rules.

### Check a word

**Review** selects one example per disputed spelling. It includes specific alternatives, such as two uncertain readings with different accents, and unusual words with multiple close decisions. A single weak syllable is common, especially in familiar words. Clear repeat mentions help rule those cases out. There is no fixed quota. The number shown is a reading aid and cannot estimate the number of errors.

1. Click a dotted underline or press **Review**. Double-click any other word or use Alt/Option-click. From a focused timestamp, use Left or Right to select a word, then Enter to edit.
2. Play the excerpt. Choose from up to four spellings or type your own. A single word can become a phrase. For a suggestion from the same recording, a second play button lets you compare the two occurrences. Press Down in the text field to reach the choices, Left or Right to move and Enter to put one in the field. Down returns to the field. You can keep typing while the model checks the audio.
3. **Correct** updates the text and saves your spelling for this recording language. **Keep original** confirms the existing word. Escape closes the editor without saving. Close variants can help immediately at uncertain occurrences in the open document. A rewrite such as a number or an unrelated phrase remains a suggestion elsewhere. If the browser cannot save the word, the edit stays in this document and the app tells you.
4. To forget a spelling, select its recording language, open **Dictionary**, remove the word under **Your corrections** and save. Clear the text area to remove shared spellings.

The editor first looks in your dictionary, the current transcript and any saved words for the recording language. For example, the [Russian White Nights upload](../tests/fixtures/white-nights-ru.opus) contains a clear instance of `солидной наружности` later in the hour. It can supply a two-word choice for the earlier fused spelling. If there is room, the model also checks the selected passage locally. Opening the editor never downloads another checkpoint. When there is no close match, the field still accepts your spelling. Previewing a choice leaves the transcript and dictionary unchanged.

The transcript, playback cues, search, clipboard copy and TXT export use the revised words. Edits keep the surrounding audio timeline. Replacing one word with several divides its interval between the new words. Word times are approximate. A phrase must fit in a recognition window.

### File and microphone windows

The browser reads a file once for the initial transcript. It looks for the lowest energy from 10 to 20 seconds in 20 ms steps, keeping at least two seconds for the remainder. It measures 100 ms on each side in Russian and Ukrainian, 60 ms elsewhere. The last window can be shorter. Each sample belongs to exactly one primary window. This works on both CPU and WebGPU, including the presentation timeline of an MP4 or MOV.

Several positions within a single silence count as one pause. If two separate pauses both have zero energy, the reader may move the first cut forward by one 20 ms block to complete a 40 ms encoder step. The new position must still have zero energy. A single pause or a nonzero minimum stays in place. The same rule applies to confirmed microphone windows.

The microphone uses the same 20-second limit with two seconds of lookahead. While the recording grows, drafts use short pauses up to six seconds apart. At 16 seconds the decoder revisits earlier words together with up to 14 seconds of context. If that exact range also wins the final pause search, the engine can reuse its inference. A draft clipped for display never updates the language history or becomes a final window. Finishing the recording uses all remaining audio. The native CLI keeps its 16-second limit.

To see text as you speak, subscribe to `onPartial`. The app does this automatically. A client that omits drafts receives only confirmed segments. The first one on a long take needs 22 seconds of buffered audio, compared with 18 seconds in the earlier release. A shorter recording finishes as soon as its input ends and the remaining audio is processed.

### First-pass ranking

The default decoder follows one acoustic path. For English, Russian, Ukrainian, French and German it keeps the runner-up token at close decisions on that path. The CPU and WebGPU implementations share the same word checks. A local alternative can change the spelling of one word in a window while keeping the original frame times. It cannot change word boundaries, transcribe silence, change capitalization or override an explicit spelling. Each completed window updates the temporary vocabulary once. Microphone drafts stay provisional and contribute no evidence until committed.

The frequency table and recent phrases supply evidence for one of the model's own readings. Later tokens still reflect the original acoustic choice. A separate beam search can consider more substantial differences. See [accuracy, runtime and downloads](ranking/first-pass.md).

### Demo word error rate

Each demo pass starts with an empty temporary vocabulary. The same decoder as for uploads uses earlier high-confidence words, nearby phrases and the language frequency table to rank acoustic alternatives. In-recording automatic spelling corrections apply before scoring. Demo edits and observations stay in that document. Saved personal terms and past recordings never seed a demo. Uploading the identical audio in a fresh profile gives the same text on both passes. The SDK's explicit `acousticOnly: true` option remains available for unranked controls. [Measured results](verification.md#one-hour-demo-wer).

Both one-hour demos show **WER** next to **Improve**. The score follows the whole current transcript, including spelling edits and any passages retained by **Improve**. Speaker names, timestamps and search highlights are excluded. Undo restores the previous version's score. The references come from [the book and audible chapter boundaries](../NOTICE.md#reference-words-for-the-two-demos). A reading difference or a different edition can contribute to WER.

The browser divides the minimum number of word insertions, deletions and substitutions by the number of reference words. Both sides use Unicode NFKC normalization, lowercase text, Russian ё → е and runs of letters or numbers. Punctuation separates words. Over 100% is possible. The comparison runs in a short-lived worker outside speech timing. The app checks the exact demo audio and reference before scoring. A personal recording has no reference, even if its file name matches a demo.

### Improve a recording

[Ranking results](ranking/) · [Earlier second pass](improve/) · [Run the comparisons](benchmarks.md#measure-the-improve-button)

Choose **Improve** after transcription to run speech recognition again from the beginning of the original file, demo or completed microphone recording. The decoder keeps up to five paths per step (beam 5). In token-and-duration models it merges histories at the same frame, keeps the five best and drops paths more than 4 log-score units behind the leader. RNN-T models use global path and token ranking without this cutoff. Personal files and microphone recordings use the current dictionary. Both passes use the same speech model and language data.

On a completed file, the second pass searches from 10.08 through 24 seconds. The app supplies the existing speaker turns. A gap between different speakers can win if its energy is within a factor of four of the quietest cut or below −60 dBFS. The search allows 120 ms at each end for approximate timing. An overlap between voices does not signal a pause. Without a qualifying gap the lowest-energy cut wins. The engine does not run the speaker model again.

Acoustic cuts can move. The worker fits whole words to the original editing intervals and checks the spelling on both sides when a cue straddles a cut. This keeps an early cue from being repeated if the following passage has to be restored. It keeps an automatic name correction only on a close competing reading in the same sound interval, with both neighboring words unchanged and no conflicting personal entry. The original audio and paragraph clocks remain available to playback and search.

Very quiet speech gets a bounded gain before feature extraction. Only complete windows below −36 dBFS RMS qualify. At least a tenth of the 20 ms blocks must fall below one fifth of the window RMS, which keeps steady background noise out. The target is −24 dBFS RMS. Gain is capped at 25× and leaves at least 5% peak headroom. Loud signals keep their original level.

For each window, **Improve** returns its winning text and up to four other spoken readings from the same search. The SDK also accepts `beam: 4` for a four-path pass without early pruning. Only comparisons with one differing word qualify for reranking. The app keeps the text and timing of a complete reading. It never substitutes a word from the frequency table. A weak alternative cannot create speech in a window the decoder classified as silence.

The temporary dictionary collects strong readings of words of at least five characters. A repeated word or a name inside a sentence can help resolve a close decision. The ranker also looks for a matching neighbouring word in recent windows. It tracks at most 1,024 words and 512 pairs, considers at most eight previous windows for pairs and ignores future windows. It learns from acoustic output before automatic rewriting. Cancelling, completing or replacing the pass discards this state, including when the next file reuses the worker.

Personal terms and their spoken forms have priority. The ranker skips mixed Latin/Cyrillic or Latin/Greek changes and accent-only differences such as `небо` and `нёбо`. The browser can use a [separate frequency table](../ranking/) for five languages. The same dynamic dictionary and phrase checks run in other languages. No previous transcript, personal terms or voice labels are sent to a server.

The app then checks for phrases missing from the new reading. When a window loses at least two words, it looks for two consecutive original words that have no overlap with any new cue, even with 160 ms of timing tolerance. At least one must have a score margin of 3 or higher. A correction or substitution cannot supply this evidence. In this case the app keeps the whole original window. This lets the two readings disagree about spelling or word boundaries without splicing together different sentences.

#### Nearly tied paths

The CPU and GPU can accumulate slightly different floating-point scores. In a duration model, this can change which history survives at the edge of the beam and move the timestamp of a word even when the text matches. Both decoders round the sorting key to the nearest 1/32,768 of a log unit at each frame, preferring the last arrival for ties. They keep the original scores for merging, confidence and pruning. The one-path decoder and the separate search for word corrections skip this ranking step.

### Checking words across an audio cut

The decoder can split a word at a pause. In the Russian example at about 15:59, two adjacent windows end and begin with `смертно` and `Тельно`. When the model hears both sides together it returns `смертельно`. The comma stays attached to the word.

**Improve** checks the two words on either side when the passes disagree there or the new token margin is at most 1. It builds an overlapping window of at most 16 seconds while reading the file, keeping the disputed words near the middle. It checks the first eligible cuts in chronological order, up to one quarter of all cuts rounded up, with a limit of 96 per file. The same encoder runs those windows with beam 1. No additional model or reread of the recording is required.

The two words on each side of a proposed change must match in spelling and acoustic position. The patch can replace up to four words or insert missing words. It cannot simply delete a passage. Words longer than two characters need support from the existing language table or at least two confident readings in this recording. Languages without a table require two confident readings even for short words. Manual edits and dictionary entries have priority.

The main progress bar, elapsed audio position, model speed and **Stop** button follow the new pass. Read, search or play the previous transcript while it runs. The app keeps the original audio, speaker analysis and names. It replaces the words only after checking that the entire audio timeline is covered. Manual corrections carry over by time and context. An ambiguous edit alignment keeps the existing passage.

**Stop** or a failed run leaves the previous transcript in place. **Undo improvement** restores the first version after a completed pass. Even when the overall error rate drops, individual words can get worse.

### What stays in the browser

The app saves shared entries and language-specific corrections in `localStorage` under `tinyasr.dictionary`. It migrates previously saved replacement pairs into preferred spellings when it reads the dictionary. Several earlier hearings can belong to one entry.

The app also collects clear names, technical terms, repeated words and distinctive long words. A separate `tinyasr.observed.<language>` entry holds up to 1,024 of these spellings per recording language, including distinct variants of the same model. When the list fills, the app can retain up to half the slots for established spellings from earlier recordings. These help confirm or suggest words after recognition. They never enter the decoder as a bulk list of hints.

Open **Dictionary → Words from recordings** to search for a word, remove it or clear the list for the selected language. Turn off **Remember words across recordings** and save to stop using and collecting the automatic list. In-file comparisons and your personal dictionary still work. Memory settings apply to subsequent passes and leave the current text intact.

Automatic memory uses individual spellings and a small bit mask for each one. A file's byte count maps to one of 32 buckets. Three distinct buckets can establish a spelling across recordings. Reopening the same file cannot increase this count, and files in the same bucket count only once. A strong word keeps just a flag. A partial transcription or an **Improve** pass never adds observations. The example follows the same rules as a local file.

This storage is plain text scoped to the browser profile and site origin. A standalone file can have separate storage. Automatic memory omits audio, file names, exact sizes, timestamps and surrounding sentences. The browser never sends the list for recognition. Clearing site data removes saved terms. No neural network weights are updated.

## JavaScript

The SDK takes an explicit dictionary per request. The host application chooses how to store it. Reuse the same instance for the two calls and close it when the user leaves the recording.

```js
import { Transcriber, suggestWords } from './tinyasr.mjs';

const asr = new Transcriber({ language: 'en' });
const settings = {
  dictionary: ['Ada Lovelace', 'GitHub | git hub'],
  vocabulary: [{ text: 'Kubernetes', forms: ['kubernetties'] }],
  wordScores: true
};

let playback;
const first = await asr.transcribe(file, { ...settings, diarization: true, onAudio: audio => { playback = audio; } });
const { checks, suggestions } = suggestWords(first.segments, { language: 'en', ...settings });
const review = [];
for (const { text, words } of first.segments) {
  for (const [index, word] of words.entries()) {
    if (checks.has(word)) {
      const last = words[index + (word.suggestion?.count ?? 1) - 1];
      review.push({
        heard: text.slice(word.from, last.to),
        suggested: suggestions.get(word)?.text ?? word.suggestion?.text,
        start: word.start,
        end: last.end
      });
    }
  }
}

// Call on demand with the original segment and zero-based word index.
function spellings(segment, index, signal) {
  const count = segment.words[index].suggestion?.count ?? 1;
  return asr.alternatives(playback, segment, index, { count, signal });
}

// Call this only when the user asks for another pass.
async function improve(signal) {
  const second = await asr.transcribe(file, {
    ...settings, beam: 5, previousSegments: first.segments,
    speakerTurns: first.diarization?.turns, signal
  });
  return second.segments;
}

function closeRecording() {
  asr.close();
}
```

Use `previousSegments` with `beam: 5` on the same completed file, before splitting the transcript into speaker turns. Pass `speakerTurns` from that recording when available. Keep them in chronological order. The returned `text` and `segments` include all boundary checks. For a progress bar, use `refinementProgress` on `segment` and `recheck` events. Individual `segment` events arrive before the checks. A plain beam-5 call does not have an earlier transcript to compare.

After transcription finishes, `alternatives` returns zero to four distinct strings from the speech model. Use the playback Blob from `onAudio` so that MP4 and MOV use their extracted audio. Pass 1–12 consecutive words from one segment. The recognizer handles one request at a time. Use an `AbortSignal` when the editor closes. If the weights are no longer in memory or in the browser cache, the list is empty. Keep the field editable if the audio format cannot seek or the request fails.

The worker seeks to the original editing interval (up to 20 seconds) to preserve the acoustic context. It searches only the selected frames with 680 ms of left context and 600 ms of right context, clipped to the window. The decoder explores up to 12 paths. Timing, nearby words, spelling and relative model scores filter out duplicates and unlikely readings. The scores rank alternatives and have no probability calibration. The first pass and **Improve** keep their own search widths.

The pure function `suggestWords` returns `checks` and `suggestions` keyed by the original word objects and up to 1,024 clear `mentions` with text and start and end times in seconds. It leaves the text intact. The app applies proposals marked `automatic` before displaying the result. A host can supply previously learned spellings as `knownWords` and the reliable subset as `strong`, keeping each language separate.

Use `vocabulary` for personal corrections. The SDK also provides an explicit `replacements` option for callers who require whole-word substitutions regardless of confidence. Those rules run once, longest first, without cascading. The app uses `vocabulary`. Dictionary hints are limited to 512 variants, 8,192 UTF-16 code units in total and up to 12 words and 96 UTF-16 code units per spelling.

Offsets are UTF-16 indices in the segment. `suggestion.count` counts words starting with this one. An applied change includes the original phrase, word count and offset in `word.replacement`.

`wordScores` defaults to `false` in the SDK. The app enables it. A margin is the smallest gap between the top two nonblank token scores in a word, rounded to eighths. A change of winner caused by a hint receives zero. The value measures a local decision and cannot be interpreted as a percentage. For a margin of 1 or less, `word.weak` gives a half-open UTF-16 range relative to the word. Read it with `text.slice(word.from + word.weak[0], word.from + word.weak[1])`. When two or more distinct spans score 0.25 or less, `word.contested` counts all low-margin spans in the word. A manual edit has no acoustic score. The app combines the SDK's [spelling decisions](../web/suggestions.js) with [local storage](../web/personal.js). The SDK reads only the settings passed by its caller. See the [types](../sdk/tinyasr.d.mts) and [example SDK project](../sdk/).

## Word review results

The full Russian [*White Nights* file](../tests/fixtures/white-nights-ru.opus) produces 243 recognition windows. With the 20-second pause search the first occurrence already reads `Небо`, the middle one reads `нёбо` and the last one reads `небо`. Double-click the middle occurrence to compare spellings. The current browser test also checks the nine distinct review markers on the unmodified hour.

The [editor test](../tests/word-review.mjs) joins four original passages in memory to exercise the two uncertain accents and a fused word. It hears `Нёбо`, `нёбо` and `небо`. Saving the first correction yields `Небо`, `небо` and `небо` on replay. The same test checks the split into `солидной наружности` against the later spoken example. These four passages are excluded from the accuracy totals.

### Earlier results with a 16-second limit

With the [long-recording update](optimization/), the [*White Nights* test file](../tests/fixtures/white-nights-ru.opus) has 279 paragraphs and the first pass learns 587 spellings. The app proposes `Небо` for a repeated weak `Нёбо` when there is a clearer `небо` elsewhere. This comparison stays manual. An isolated lowercase word with uncertainty confined to its ending needs more supporting evidence to reach the queue. This can leave some recognition errors unmarked. Any word remains editable by double-click.

The review list still contains six entries on the first run and five after accepting `Небо`. We also replayed 775 individual Russian test files on the new cuts with and without the review adjustment. Both runs marked the same three emitted errors with beam 1 and the same four with beam 4. Neither run applied an automatic substitution on that split.

At a recognition cut the model loses context on one side. A stricter review rule hid two genuine mistakes in the last word of a segment on the additional Russian recordings. The final rule keeps words with three close calls on either side of an internal cut eligible for review. On the same recognition output, the original and revised rules marked identical word positions across all 16 [long FLEURS recordings](optimization/#browser-accuracy).

### Earlier review comparison

We compared [the previous app](https://github.com/pfrankov/tinyasr-gpu/commit/ea4414982115355a77170000d06bd53109949920) with the earlier review implementation in Chrome 159 on a MacBook Pro M4 Pro. Each run processed the complete Russian *White Nights* recording with WebGPU.

| Russian hour, 8,274 words | Previous | Review update |
| --- | ---: | ---: |
| Review items in a fresh profile | 897 | 6 |
| Review items on reopening after saving `Нёбо` as `Небо` | 895 | 5 |
| Automatically learned spellings on the first pass | 33 | 577 |

On the English hour the same comparison went from 298 to 3 review items and from 37 to 804 automatically learned spellings. Both releases fixed `Putersburg` at 41:19.

The earlier saved rule produced `Небо`, `Небо`, `небо`. Adding `Небо` to the shared list capitalized all three. Both cases now give `Небо`, `небо`, `небо`. We checked the text against search, TXT export, reload and **Improve**.

For a separate stress test we synthesized 12 sentences about the sky and the palate with the Russian Milena voice. Running the WASM CPU decoder with and without the saved correction gave identical transcripts in all 24 comparisons across the two beam widths. This preserved `верхнее нёбо` on the second pass. The recognizer still missed two of the 12 target words on the first pass and one on the second. These examples helped tune the rule.

We also scored 775 separate Russian FLEURS test clips against 15,105 normalized reference words. The previous selection used a margin of 1 or less. The new selection uses the same acoustic scores, plus context and repeated spellings. Both runs started with empty automatic memory.

| Pass | Visible errors | Previous flags | Errors among them | Current flags | Errors among them |
| --- | ---: | ---: | ---: | ---: | ---: |
| Beam 1 | 809 | 634 | 294 | 4 | 4 |
| Beam 4 | 776 | 626 | 260 | 4 | 4 |

The smaller list prioritizes a few checks at the cost of recall. The first pass surfaced 4 of 809 visible errors (0.5%). Deletions have no emitted word to mark. The four matches are too few to predict precision on another recording. No suggestions received credit as corrections.

The scorer folds `ё` into `е` and ignores punctuation, so we also compared the original transcripts. The normalized error totals stayed at 946 for beam 1 and 906 for beam 4 in both checks below.

- With the saved correction `Нёбо` → `Небо`, each pass changed one word on the 775 recordings. Both changes agreed with the reference for a description of the northern lights. The first pass also suggested the same correction on a different reading of that sentence.
- With just `Небо` in the shared dictionary, beam 1 stayed identical. Beam 4 changed one `нёбо` to `небо` in a description of the sky and removed one comma in another recording.

### How often was the right spelling offered?

On December 18, 2026, we ran the [SDK choice benchmark](../scripts/benchmark-choices.mjs) in Chrome 159.0.8154.110 on an Apple M4 Pro with WebGPU. Each query used the loaded Russian model with no dictionary. Time spans the full `alternatives` call, from reading local audio to receiving the list. The browser rendered no editor during this measurement.

| Russian FLEURS | Files with probes | Errors probed | Any options | Reference first | Reference in up to 4 | Median | 95th percentile |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Development | 50 of 356 | 57 | 55 | 28 | 35 | 88 ms | 105 ms |
| Test | 144 of 775 | 163 | 159 | 89 | 114 | 89 ms | 108 ms |

The [selection script](../scripts/score-review.py) aligns first-pass words and references using Python's `SequenceMatcher` with `autojunk=False`. It keeps isolated one-for-one substitutions with a raw margin at most 1 and at least three letters on each side. It excludes numbers and words split by normalization. The browser verifies the original word and score before each request. Reference matching ignores case and treats `е` and `ё` as equivalent. The reference stays outside the recognizer.

The correct spelling appeared in **114 of 163** selected test cases (69.9%). This measures how often a reader could pick the reference for that specific kind of error. The app's shorter review queue uses different selection rules. A suggestion changes the document only after confirmation, so these hits give no automatic WER credit. Both splits informed development of the filters.

## Automatic correction checks

The [review timings](word-review.csv) cover the final spelling check, local learning and the immediate update to the transcript. The two builds used separate Chrome 159 profiles on the same M4 Pro, with WebGPU and pinned local weights. Each processed the full hour once to warm up and five more times in alternating order. Medians below exclude warm-up.

| Sample | Previous review | Current review | Difference per hour of audio |
| --- | ---: | ---: | ---: |
| Russian | 11.2 ms | 17.3 ms | +6.1 ms |
| English | 10.8 ms | 16.4 ms | +5.6 ms |

For each language, all 12 runs produced the same text, timestamps and speaker labels with an empty personal dictionary. The player reports ASR computation separately. The extra word check uses existing scores and runs once per pass. See [how to run the comparison](benchmarks.md#word-review-and-learning).

End-to-end times varied more than the word check. The [first series](word-review-calibration.csv) preceded a fix for repeated words where only one occurrence required review. Both series had identical output hashes, review counts and vocabulary sizes. The table shows median seconds from the sample click to the reviewed text, before the final speaker labels.

| Series | Russian, previous | Russian, candidate | English, previous | English, candidate |
| --- | ---: | ---: | ---: | ---: |
| First | 8.672 | 8.578 | 6.908 | 6.935 |
| Release | 6.733 | 7.367 | 6.844 | 7.161 |

In the release series, model computation alone went from 6.181 to 6.863 seconds in Russian and from 6.340 to 6.572 seconds in English. The two series do not establish a consistent change in model throughput. The CSV's separate `app_ready_ms` includes the time Playwright took to observe the completed speaker labels.

### Earlier automatic spelling release

In Chrome 159.0.8154.110 on an M4 Pro, the final word check on a one-hour example took a median **8.4 ms in English** and **10.6 ms in Russian**. We timed the synchronous call to `quality.ready` in the app, including local storage and any immediate transcript update. The timer starts after ASR reports a complete transcript. There is no extra model pass. The speed shown in the player continues to measure model computation only.

The [individual measurements](automatic-words.csv) alternate [the dictionary release](https://github.com/pfrankov/tinyasr-gpu/commit/7fb610ad58bb96e728dcf471366d68196bec59a4) and the automatic version. Each used a separate Chrome page, the same pinned local model responses, WebGPU and the built-in player. Run 0 warmed each page. Medians use runs 1–5. `text_ready_ms` and `app_ready_ms` start at the example click and end after word checks and speaker analysis respectively. Run-to-run variation of the model itself was greater than the cost of checking spellings.

We also replayed the scored WebGPU words from Russian recordings. Each file had its own timeline and could use spellings collected from earlier files of the same language.

| Input | Automatic changes | What we checked |
| --- | ---: | --- |
| English White Nights upload, both beam widths | 1 per pass | `Putersburg` became `Petersburg` in text, search and export. Both the CPU and GPU runs reused the spelling in a separate excerpt after reload. |
| Russian White Nights upload, both beam widths | 0 | No changes to the one-hour transcript. |
| Russian FLEURS, 356 dev and 775 test clips, both beam widths | 0 | Human-reference word error counts stayed the same. Suggestions awaiting review receive no credit. |
| Balalaika, 193 separate files, 32,645.55 s, beam 1 | 0 | Checked for unexpected changes. This set has machine-generated references. |

As a separate diagnostic, we placed the 775 FLEURS test outputs on **one artificial timeline** in file-name order, preserving all original recognition windows. Some speakers read the same sentence. This supplied matching neighbours for `телевизению → телевидению` and `динозаров → динозавров`. Beam 1 went from 946 to 944 errors out of 15,105 words. Beam 4 already had the first spelling right and went from 906 to 905 errors. These examples helped set the rules. They do not establish a general accuracy gain on independent recordings.

## Browser measurements

These earlier timings cover the initial dictionary release.

December 18, 2026. Each one-hour test processed the complete Russian or English Opus sample in desktop Chrome through `Transcriber.transcribe` on an empty page. We compared [97b9298](https://github.com/pfrankov/tinyasr-gpu/commit/97b92981efdf52f987ce6db7816f5ddcc1f99683) with automatic word scoring, then scoring with [48 dictionary entries](../tests/fixtures/recognition-dictionary.txt). We measured the optional second pass separately.

The table reports median ASR model time in seconds. The two **Call** columns include input decoding and delivery of the transcript with the dictionary enabled. Model time excludes transfers, model setup, audio preparation and UI work. These runs exclude speaker detection and semantic indexing. The last column measures an independent warm beam-4 call. The initial pass is additional.

| Machine | Hour | Previous | Scores | Scores + dictionary | Call | Beam 4 + dictionary | Call |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian | 4.151 | 4.307 | 4.091 | 4.138 | 8.261 | 8.292 |
| MacBook Pro M4 Pro | English | 3.931 | 3.969 | 4.086 | 4.121 | 7.134 | 7.159 |
| Windows RTX 4090 | Russian | 0.579 | 0.603 | 0.595 | 1.074 | 2.670 | 2.717 |
| Windows RTX 4090 | English | 0.537 | 0.562 | 0.547 | 1.080 | 2.114 | 2.162 |

The Mac ran Chrome 159.0.8154.110 with five measured first passes and three beam-4 passes. Windows ran Chrome 158.0.8127.36 with seven and five passes. Each mode processed a short WAV and one full warm-up first. Run 0 is excluded. First-pass modes alternated in reverse order on successive rounds. Small differences can reflect run-to-run variation. The [individual runs](recognition-runs.csv) include first-text latency, complete-call time and hashes of the text and word timings. For each language and mode the hashes matched across both machines. With an empty dictionary the new first pass preserved both hashes of the earlier build.

CPU-only tests used a separate 64.8-second mono WAV made by repeating the [5.4-second fixture](../tests/fixtures/ru.wav) twelve times. These are median model times over three warmed runs in Chrome.

| Machine | Previous | Scores | Scores + dictionary | Beam 4 + dictionary |
| --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | 0.978 s | 0.997 s | 0.997 s | 1.355 s |
| Windows Core i7-11700KF | 1.458 s | 1.449 s | 1.459 s | 2.463 s |

## Recognition quality

See the [first-pass comparison](ranking/first-pass.md) for the current default and the [second-pass study](ranking/) for the effect of ranking complete alternatives. The [earlier Improve study](improve/) covered 9,464 files in five languages. Its first pass made 17,939 word errors and the second pass with quiet speech adjustment and missing-phrase protection made 16,618. The new ranking evaluation excludes the training files from that study.

With the [updated pause detector](optimization/#browser-accuracy), individual Russian FLEURS test clips produced 931 word errors at beam 1 (6.16% WER) and 894 at beam 4 (5.92% WER). The original [dictionary and beam study](https://github.com/pfrankov/tinyasr-gpu/commit/7fb610ad58bb96e728dcf471366d68196bec59a4) below used the earlier boundaries.

The Russian FLEURS test split contains 775 recordings and 15,105 normalized reference words. With no dictionary the first pass made 946 word errors (6.26% WER). Beam 4 made 906 (6.00%). Of the 775 files, 83 improved, 53 worsened and 639 kept their error count. The 48-entry list gave the same corpus error counts. Individual words can still change, especially inflected names.

The [review measurements](#word-review-results) compare the app's selection to the previous score threshold. We evaluated these heuristics on Russian. Results can vary by language and recording.


An earlier stress test used 162 Russian country names in the nominative. The totals were 946 errors for beam 1 and 905 for beam 4. In some sentences a hint still changed a correct inflection.

### Names and technical terms

We tested [48 entries](../tests/fixtures/recognition-dictionary.txt) on synthesized Russian sentences. Each condition had 36 target utterances split evenly between names, brands and technical terms, and 16 unrelated controls. The numbers count utterances containing the target as contiguous normalized words. A phonetic suggestion alone earns no credit. We started with an empty personal vocabulary.

| Audio | Beam 1 | Beam 1 + dictionary | Beam 4 | Beam 4 + dictionary |
| --- | ---: | ---: | ---: | ---: |
| Clean | 21/36 | 22/36 | 21/36 | 24/36 |
| Added noise | 13/36 | 17/36 | 13/36 | 19/36 |

All 416 transcripts matched the [earlier results](recognition-terms.csv) when we repeated the test with the same input hashes and a smaller bonus for ordinary words up to four letters. None of the 16 unrelated controls in either condition acquired a target from the list.

These engineering examples helped tune dictionary strength. They use just one macOS voice, Milena, at 170, 189 or 206 words per minute. The noise condition adds white Gaussian noise at 12 dB SNR. They do not measure meeting accuracy across accents or languages.

## Reproduce the accuracy checks

Follow the [corpus setup](benchmarks.md#corpora-and-accuracy) for the Russian FLEURS test split. The commands below use the compiled WebGPU implementation, a local checkpoint and Python 3.12. The JSONL files include the actual words, so keep private recordings and results out of version control.

```sh
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
for beam in 1 4
do
  BEAM=$beam WORD_SCORES=1 node scripts/benchmark-batches.mjs .cache/test 1 ru > ".cache/beam-$beam.jsonl"
  python3 scripts/score-review.py .cache/test/references.tsv ".cache/beam-$beam.jsonl"
  python3 scripts/score-review.py .cache/test/references.tsv ".cache/beam-$beam.jsonl" --threshold 1
  DICTIONARY=tests/fixtures/recognition-dictionary.txt BEAM=$beam WORD_SCORES=1 \
    node scripts/benchmark-batches.mjs .cache/test 1 ru > ".cache/dictionary-$beam.jsonl"
  python3 scripts/score-review.py .cache/test/references.tsv ".cache/dictionary-$beam.jsonl"
done
node scripts/benchmark-choices.mjs .cache/test .cache/beam-1.jsonl
```

With `WORD_SCORES=1`, each run evaluates complete files in order with fresh in-memory language storage. The default scorer applies automatic changes and evaluates review items. Pass `--threshold 1` to score the raw words with the earlier threshold. For the single-word check use a UTF-8 file containing only `Небо` as `DICTIONARY`.

The [scorer](../scripts/score-review.py) uses the repository's Russian normalization and Levenshtein alignment. It checks every reference and requires the normalized words to reconstruct the normalized transcript. Precision and recall are fractions. WER is a percentage. See [SDK timing options](benchmarks.md#compare-decoding-settings) for individual recording measurements.

### Browser verification

```sh
npm run standalone
node tests/personal.mjs
CPU=1 node tests/personal.mjs
STANDALONE=1 node tests/personal.mjs
node tests/refinement.mjs
STANDALONE=1 node tests/refinement.mjs
REQUIRE_WEBGPU=1 node tests/refinement.mjs --public
node tests/automatic.mjs
CPU=1 node tests/automatic.mjs
node tests/automatic.mjs --public
node tests/word-review.mjs
CPU=1 node tests/word-review.mjs
STANDALONE=1 node tests/word-review.mjs
node tests/word-review.mjs --public
node tests/word-choices.mjs
CPU=1 node tests/word-choices.mjs
STANDALONE=1 node tests/word-choices.mjs
node tests/word-choices.mjs --public
```

The [Russian White Nights upload check](../tests/word-review.mjs) covers capitalization, learning, language isolation, review, search, export and improvement. The English automatic check extracts two excerpts of *White Nights* in memory. It transcribes the shorter clip before and after the full hour, plays both occurrences in the longer excerpt, reloads the page, checks a second language, saves a user override, clears the automatic list and rechecks the override. The public run uses the deployed page and actual model downloads.

For the catalog sweep set `TINYASR_MODELS_DIR` to the directory with all 37 verified archives and both speaker models. Supply one speech WAV per language code in the samples directory, including the full variant label. Some variants can share a recording. We checked 94 codes with 74 distinct clips. This checks execution and CPU/WebGPU agreement separately from accuracy.

```sh
node tests/catalog.mjs /path/to/samples --quality
node tests/gpu-batch.mjs /path/to/samples
```

The app check saves the dictionary, reloads it, requests each language, opens and dismisses the word editor, compares both passes on WebGPU and CPU, and undoes improvement. The lower-level test compares the GPU token search against the WASM decoder on the same encoder output, including frame indices, quantized margins, silence and switching back to an empty dictionary. See the [expected interface behavior](scenarios.md#dictionary-review-and-improvement).
