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

An exact spelling match restores preferred capitalization. A spoken variant offers a suggestion. For instance, `CUDA | куда` lets a Russian speaker decide whether the word means the technology or the ordinary question “where?”. For a name that changes with grammatical case, include the forms you expect. A rare symbol or a different writing system can prevent a literal match. Include the pronunciation in the recording language.

### Check a word

1. Click a dotted underline or press **Review** to visit the next candidate. The counter includes both close decisions and dictionary suggestions. Double-click any other word or use Alt/Option-click. From a focused timestamp, use Left or Right to select a word, then Enter to edit.
2. Play the short excerpt in the dialog. Choose **Keep original** to confirm the current spelling or type a correction. A single word can become a phrase.
3. Leave **Remember this replacement** unchecked for a one-time edit. Check it to apply the exact word or phrase automatically to future recordings in this language. Correcting a remembered phrase again updates its original rule.
4. To forget a replacement, select that recording language, open **Dictionary**, remove the rule and save. Clear the text area to remove shared spellings.

The transcript, playback cues, search, clipboard copy and TXT export use the revised words. Edits keep the surrounding audio timeline. Replacing one word with several divides its interval between the new words. Word times are approximate. A phrase must fit in a recognition window.

**Improve** runs speech recognition again with up to four competing hypotheses per step. The default first pass selects one. The existing text, speaker controls and player remain available during the second pass. Only a completed pass can replace the document. Cancel to keep the first version or choose **Undo improvement** afterwards. Manual edits carry across versions. An ambiguous edit alignment keeps the existing passage. The app reuses speaker analysis. It does not automatically run a second pass or require another speech model.

### What stays in the browser

The app stores only shared entries and confirmed replacement pairs for this feature in `localStorage` under `tinyasr.dictionary`. This is plain text scoped to the browser profile and site origin. A standalone file can have separate storage. Clearing site data removes saved terms. Audio and the rest of the transcript are excluded from the dictionary. Confirmations update the list locally and leave the neural network weights unchanged.

## JavaScript

The SDK takes an explicit dictionary per request. The host application chooses how to store it. Reuse the same instance for the two calls and close it when the user leaves the recording.

```js
import { Transcriber } from './tinyasr.mjs';

const asr = new Transcriber({ language: 'en' });
const settings = {
  dictionary: ['Ada Lovelace', 'GitHub | git hub'],
  replacements: [{ from: 'kubernetties', to: 'Kubernetes' }],
  wordScores: true
};

const first = await asr.transcribe(file, settings);
const review = [];
for (const { text, words } of first.segments) {
  for (const [index, word] of words.entries()) {
    if (word.margin <= 1 || word.suggestion) {
      const last = words[index + (word.suggestion?.count ?? 1) - 1];
      review.push({
        heard: text.slice(word.from, last.to),
        suggested: word.suggestion?.text,
        start: word.start,
        end: last.end
      });
    }
  }
}

// Call this only when the user asks for another pass.
function improve(signal) {
  return asr.transcribe(file, { ...settings, beam: 4, signal });
}

function closeRecording() {
  asr.close();
}
```

Offsets are UTF-16 indices in the segment. `suggestion.count` counts words starting with this one. An applied replacement includes the original phrase, word count and offset in `word.replacement`. Explicit replacements match whole words or phrases once, longest first. They do not cascade. Terms are limited to 512 variants, 8,192 UTF-16 code units across hints, and up to 12 words and 96 UTF-16 code units per spelling.

`wordScores` defaults to `false` in the SDK. The app enables it. A margin is the smallest gap between the top two nonblank token scores in a word, rounded to eighths. A change of winner caused by a hint receives zero. The value measures a local decision and cannot be interpreted as a percentage. Manual replacements have no acoustic score. See the [types](../sdk/tinyasr.d.mts) and [example SDK project](../sdk/).

## Browser measurements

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

The Russian FLEURS test split contains 775 recordings and 15,105 normalized reference words. With no dictionary the first pass made 946 word errors (6.26% WER). Beam 4 made 906 (6.00%). Of the 775 files, 83 improved, 53 worsened and 639 kept their error count. The 48-entry list gave the same corpus error counts. Individual words can still change, especially inflected names.

With a review threshold of 1.0 chosen on the development split, the first pass marked 634 of 15,050 emitted words. Of these, 294 aligned to substitutions or insertions (46.4%). This captured 36.3% of the 809 visible errors. Of unmarked words 3.6% were incorrect. Deletions have no word to mark. The threshold has been evaluated on Russian and may behave differently in other languages.


A separate stress test used 162 Russian country names in the nominative. The totals were 946 errors for beam 1 and 905 for beam 4. In some sentences a hint still changed a correct inflection. Use automatic replacement only for predictable errors.

### Names and technical terms

We used [the same 48 entries](../tests/fixtures/recognition-dictionary.txt) on a small set of synthesized Russian sentences. Each condition had 36 target utterances split evenly between names, brands and technical terms, and 16 unrelated controls. The numbers count utterances containing the target as contiguous normalized words. A phonetic suggestion alone earns no credit. No saved replacements were used.

| Audio | Beam 1 | Beam 1 + dictionary | Beam 4 | Beam 4 + dictionary |
| --- | ---: | ---: | ---: | ---: |
| Clean | 21/36 | 22/36 | 21/36 | 24/36 |
| Added noise | 13/36 | 17/36 | 13/36 | 19/36 |

The [individual sentences and transcripts](recognition-terms.csv) include the controls. These engineering examples helped tune dictionary strength. They use just one macOS voice, Milena, at 170, 189 or 206 words per minute. The noise condition adds white Gaussian noise at 12 dB SNR. They do not measure meeting accuracy across accents or languages.

## Reproduce the accuracy checks

Follow the [corpus setup](benchmarks.md#corpora-and-accuracy) for the Russian FLEURS test split. The commands below use the compiled WebGPU implementation, a local checkpoint and Python 3.12. The JSONL files include the actual words, so keep private recordings and results out of version control.

```sh
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
for beam in 1 4
do
  BEAM=$beam WORD_SCORES=1 node scripts/benchmark-batches.mjs .cache/test 1 ru > ".cache/beam-$beam.jsonl"
  python3 scripts/score-review.py .cache/test/references.tsv ".cache/beam-$beam.jsonl"
  DICTIONARY=tests/fixtures/recognition-dictionary.txt BEAM=$beam WORD_SCORES=1 \
    node scripts/benchmark-batches.mjs .cache/test 1 ru > ".cache/dictionary-$beam.jsonl"
  python3 scripts/score-review.py .cache/test/references.tsv ".cache/dictionary-$beam.jsonl"
done
```

The [scorer](../scripts/score-review.py) uses the repository's Russian normalization and Levenshtein alignment. It checks every reference and requires the normalized words to reconstruct the normalized transcript. Precision and recall are fractions. WER is a percentage. See [SDK timing options](benchmarks.md#compare-decoding-settings) for individual recording measurements.

### Browser verification

```sh
npm run standalone
node tests/personal.mjs
CPU=1 node tests/personal.mjs
STANDALONE=1 node tests/personal.mjs
node tests/refinement.mjs
```

For the catalog sweep set `TINYASR_MODELS_DIR` to the directory with all 37 verified archives and both speaker models. Supply one speech WAV per language code in the samples directory, including the full variant label. Some variants can share a recording. We checked 94 codes with 74 distinct clips. This checks execution and CPU/WebGPU agreement separately from accuracy.

```sh
node tests/catalog.mjs /path/to/samples --quality
node tests/gpu-batch.mjs /path/to/samples
```

The app check saves the dictionary, reloads it, requests each language, compares both passes on WebGPU and CPU, and undoes improvement. The lower-level test compares the GPU token search against the WASM decoder on the same encoder output, including frame indices, quantized margins, silence and switching back to an empty dictionary. See the [expected interface behavior](scenarios.md#dictionary-review-and-improvement).
