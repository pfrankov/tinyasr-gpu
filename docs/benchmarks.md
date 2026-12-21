# Running the benchmarks

[Streaming, input queues and pause detection](optimization/reproduce.md) · [File startup comparison](startup.md) · [Browser computation](web-performance.md) · [Raw SDK timings and output digests](web-runs.csv)

[Native CUDA comparison on both demos](demo-native.md#reproduce-the-benchmark) · [Results by machine](verification.md) · [Browser SDK](#browser-sdk) · [Native Rust CLI](#native-rust-cli) · [Native model only](#model-only) · [File and resident PCM](#file-and-resident-pcm) · [Corpora and accuracy](#corpora-and-accuracy) · [Recalculate the results](#recalculate-the-results)

Run commands from the repository root. Shell examples use Bash. On Windows, use PowerShell for the browser, the Rust CLI and the native demo comparison. The separate tinyasr-ru CUDA package runs under Linux or WSL2. Keep other GPU jobs idle. Record the commit, the actual backend, driver, model, input SHA-256 and repeat count.

## Choose the timing boundary

| Question | Measurement | Rate |
| --- | --- | --- |
| How long do different native models take for one hour? | [Time from decoded PCM to text](demo-native.md) on one RTX 4090 | `3600000 / median(ms)` over three warm runs |
| How fast is the browser model? | `computeMs`, the union of active model intervals | `duration * 1000 / computeMs` |
| How long until the web caller gets the transcript? | `totalMs`, including preparation and delivery | `duration * 1000 / totalMs` |
| How fast is the Rust model on this device? | `compute_s` from one CLI JSON row | `duration_s / compute_s` |
| How fast are the specialized encoder and decoder? | `compute_s` array from the [model-only runner](../scripts/benchmark-model.py) | `duration_s / median(compute_s)` |
| How much audio can a native queue finish? | `elapsed_s` from `tinyasr-ru bench` | `nonempty_audio_s / elapsed_s` across all measured passes |

For repeated runs on the **same input**, report the best speed as audio duration divided by the shortest valid time. Report the median time, the rate at that median and the number of runs alongside it. For queues, divide the sum of nonempty audio durations by the sum of measured wall times. Never average rounded multipliers. Keep cold starts, profiles, input formats and devices separate.

A fast run with missing speech is a failed check. Inspect empty ranges, text hashes and word error rate (WER) before comparing results. An identical hash checks repeatability. It cannot establish transcription accuracy.

## Browser SDK

Install stable Rust, rustup and Node.js 22 or newer. Use an installed Chrome or Edge when checking hardware acceleration.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run sdk
export CHROME_CHANNEL=chrome
node scripts/benchmark.mjs webgpu web/example-en.opus en 6
node scripts/benchmark.mjs webgpu web/example.opus ru 6
```

For Windows PowerShell, use `$env:CHROME_CHANNEL = 'chrome'` or `$env:CHROME_CHANNEL = 'msedge'` before the Node commands. For Playwright Chromium, leave `CHROME_CHANNEL` unset and run `npx playwright install chromium`. To test other engines on macOS, install them first.

```sh
npx playwright install webkit firefox
BROWSER=webkit node scripts/benchmark.mjs webgpu web/example.opus ru 3
BROWSER=firefox node scripts/benchmark.mjs cpu web/example-en.opus en 1
CPU_WORKERS=1 node scripts/benchmark.mjs cpu web/example.opus ru 1
```

The [runner](../scripts/benchmark.mjs) imports only the SDK in an empty page and warms it with a 5.4-second WAV. Pass `webgpu`, `cpu` or `auto`, a path, a language code and 1–10 repeats. Strict modes require that backend. Check `backend` and `cpuWorkers` in the run records. The final JSON line reports `medianComputeMs`, `medianTotalMs`, `realtimeX`, `sha256` and `timingSha256`. Only the model time contributes to the app's speed indicator.

The [latest browser comparison](web-performance.md) used `CPU_WORKERS=6`. Run each WebGPU case in four fresh browsers, first two calls on the control, then three and two on the optimized build, then three on the control. Run each CPU case once per browser in the same order. Use the same runner for both SDKs. Do not discard the first long call after the short warm-up.

The [earlier comparison](verification.md#browser) used two series of three passes in Chrome and Edge, reversing version and language order for the second series. WebKit used three passes per version and language.

### Compare decoding settings

Use the same file, hardware, backend and browser. Each line below runs in its own browser. Supply a local UTF-8 file with one entry per line, for example `GitHub | git hub`.

```sh
WORD_SCORES=1 node scripts/benchmark.mjs webgpu web/example-en.opus en 5
DICTIONARY=terms.txt WORD_SCORES=1 node scripts/benchmark.mjs webgpu web/example-en.opus en 5
DICTIONARY=terms.txt WORD_SCORES=1 BEAM=5 node scripts/benchmark.mjs webgpu web/example-en.opus en 5
```

`BEAM` accepts `1` (default), `4` or `5` (the current **Improve** search). `WORD_SCORES=1` requests the same margins as the app. The final summary includes the number of dictionary entries. The SDK reads only the terms supplied in that request. To compare with a warm hour, keep the first long call separate and take the median of the remaining calls. See the [accuracy and review checks](recognition.md#reproduce-the-accuracy-checks) for corpus commands.

### Measure demo WER

Use the same SDK, browser and device for all three recordings. The older Russian control uses its reference from commit [8becc5c](https://github.com/pfrankov/tinyasr-gpu/blob/8becc5c065c5ed89fa7b68014bbc180f12f1ff4b/web/example.wer.json), so that row requires the commit in local Git history. Both current demos are self-contained in the checkout.

```sh
npm run standalone
export CHROME_CHANNEL=chrome
unset DICTIONARY ACOUSTIC_ONLY
for beam in 1 4 5
do
  DEMO_WER=1 BEAM=$beam node scripts/benchmark.mjs webgpu tests/fixtures/white-nights-ru.opus ru 2
  DEMO_WER=1 BEAM=$beam node scripts/benchmark.mjs webgpu web/example.opus ru 2
  DEMO_WER=1 BEAM=$beam node scripts/benchmark.mjs webgpu web/example-en.opus en 2
done
node tests/demo-wer.mjs
node tests/demo-wer.mjs --standalone
CPU=1 node tests/demo-wer.mjs
BROWSER=webkit node tests/demo-wer.mjs
BROWSER=webkit node tests/demo-wer.mjs --standalone
node tests/boundary-pass.mjs
node tests/boundary-pass.mjs --sdk
CPU=1 node tests/boundary-pass.mjs
node tests/boundary-pass.mjs --loss
```

`DEMO_WER=1` checks the recording and reference hashes and scores the SDK output after timing. It rejects external dictionary files. Each ranked pass builds context from its own audio. To isolate the acoustic decoder, add `ACOUSTIC_ONLY=1`. These separate beam runs omit `previousSegments` and the page's final spelling edits. Use `tests/demo-wer.mjs` for the actual displayed WER. The shorter boundary test checks the clock, progress and manual edits on a real excerpt. With `--loss`, it deliberately loses the WebGPU device during the extra check and verifies that the CPU completes the same recording.

The [page check](../tests/demo-wer.mjs) uses the independent Python corpus scorer on the displayed text. **Improve** uses beam 5, missing-speech protection and selective boundary checks. For a deployment check, compare `git rev-parse HEAD` with [the published revision](https://pfrankov.github.io/tinyasr-gpu/revision.txt). Run `node tests/demo-wer.mjs` locally and `node tests/demo-wer.mjs --public` on the same browser and device. The four JSON lines include the displayed transcript hash, edit count, reference length and actual backend. The test also checks the WER on screen, undo and a manual edit. See the [results](verification.md#one-hour-demo-wer).

The standalone check saves the models, cuts the network connection and reopens the local HTML. The English example must retain both speakers and the change at 28:18 before and after **Improve**. Missing labels alone would leave the WER unchanged.

### Measure first-pass ranking

See [paired results](ranking/first-pass.md) for both GPUs and the CPU. Build the current SDK and a clean checkout of [5c32008](https://github.com/pfrankov/tinyasr-gpu/tree/5c320086a16ff5639418b1032eec510fcca5a031). Set `OLD_SDK` to the old `target/sdk` directory. Use [local weights](#use-local-weights) and run the commands from the current checkout.

```sh
export CHROME_CHANNEL=chrome WORD_SCORES=1 TINYASR_MODELS_DIR="$PWD/.cache"
unset DEMO_WER DICTIONARY
for lang in ru en
do
  file=tests/fixtures/white-nights-ru.opus
  if [ "$lang" = en ]; then file=web/example-en.opus; fi
  CANDIDATE_DIR="$OLD_SDK" BEAM=1 node scripts/benchmark.mjs webgpu "$file" "$lang" 3
  CANDIDATE_DIR=target/sdk BEAM=1 node scripts/benchmark.mjs webgpu "$file" "$lang" 3
  CANDIDATE_DIR=target/sdk BEAM=4 node scripts/benchmark.mjs webgpu "$file" "$lang" 3
done
```

Run each of the six possible command orders once. Reverse the order for English and alternate which language starts each round. For CPU, replace `webgpu` with `cpu` and set `CPU_WORKERS=6`. Compare the median and best `computeMs`, time to first segment and `totalMs` separately.

For the archived comparison of ranked transcripts, use the [original runner and scoring setup](https://github.com/pfrankov/tinyasr-gpu/blob/8becc5c065c5ed89fa7b68014bbc180f12f1ff4b/docs/benchmarks.md#measure-first-pass-ranking). The current demo benchmark always isolates the decoder.

### Measure the Improve button

See the [file window comparison](file-windows.md) for the 16, 20 and 24 second experiments. The runner compares the first and improved timeline inside each build. Across builds the number of first-pass windows can change. Repeated runs must reproduce each build’s own transcript and cues.

Use a hardware WebGPU adapter. Build the current app with `npm run build`. Point `BASELINE_DIR` at a separate built `dist` directory to alternate old and new builds, or omit it for the current build alone. The runner accepts `ru` or `en` and 1–7 pairs. Leave `TINYASR_MODELS_DIR` unset to fetch the pinned assets, or supply a directory containing the speech, speaker and search assets for both languages.

```sh
export CHROME_CHANNEL=chrome
BASELINE_DIR=/path/to/old/dist node scripts/benchmark-improve.mjs ru 4 > improve-ru.jsonl
BASELINE_DIR=/path/to/old/dist node scripts/benchmark-improve.mjs en 4 > improve-en.jsonl
```

Each browser starts with the full one-hour demo. It clicks **Improve**, then **Undo improvement** and **Improve** again. Group `repeat: false` and `repeat: true` separately. Compare `improved.computeMs` for model work, `improved.totalMs` for the complete speech request and `actionMs` for the interval from the button click to the first animation frame after the new text is in the document. The first transcription, model download and speaker analysis finish before that click. The speed display uses only model work.

The `score` object counts errors in the visible first and improved transcripts. Divide each count by `referenceWords` for WER. To test a recording as a regular upload, pass the audio and its reference as the last two arguments. The reference stays in Node and is used outside the timed interval. Prepare [Russian FLEURS](optimization/reproduce.md) first. Use a fresh directory for each joined WAV.

```sh
trial="$(mktemp -d)"
git show 8becc5c065c5ed89fa7b68014bbc180f12f1ff4b:web/example.wer.json > "$trial/previous.wer.json"
node scripts/benchmark-improve.mjs ru 1 tests/fixtures/white-nights-ru.opus "$trial/previous.wer.json"
for split in dev test
do
  data=".cache/fleurs-$split"
  native/.venv/bin/python scripts/benchmark-boundaries.py "$data/references.tsv" join "$data/audio" "$trial/$split.wav"
  node scripts/benchmark-improve.mjs ru 1 "$trial/$split.wav" "$data/references.tsv"
done
```

The joined controls are one recording each. Their pause placement, recording dictionary and WER can differ from the separate-clip scores.

To isolate audio preparation, run the following comparison without model weights. It feeds both WASM builds the same decoded Russian hour and then repeats the comparison at 1/32 amplitude. Exclude the warm-up and compare paired differences in milliseconds. The script checks the original waveform bytes and sample counts.

```sh
BASELINE_DIR=/path/to/old/dist node scripts/benchmark-improve-audio.mjs > features.jsonl
```

For accuracy, prepare a [reference corpus](#corpora-and-accuracy). The batch runner uses the SDK ranker for all three widths. `--acoustic` measures the decoder without ranking. A single `BEAM=5` call has no first transcript to compare against. The low-level `--improve` comparison prepares a scored first pass, ranks final readings and checks for missing speech. It enables word scores and beam 5 itself. It excludes overlapping boundary checks. Use the button benchmark above and [demo WER checks](#measure-demo-wer) for the complete application path. The reported compute interval includes the second model pass and ranking. `rankMs` isolates candidate readout, word timing for alternatives and scoring. `reranked` counts changed windows before the missing-speech check. `kept` counts first-pass windows selected by that check.

```sh
BEAM=1 WORD_SCORES=1 node scripts/benchmark-batches.mjs .cache/test 1 ru --acoustic > acoustic.jsonl
BEAM=1 WORD_SCORES=1 node scripts/benchmark-batches.mjs .cache/test 1 ru > first.jsonl
BEAM=5 WORD_SCORES=1 node scripts/benchmark-batches.mjs .cache/test 1 ru > second.jsonl
node scripts/benchmark-batches.mjs .cache/test 1 ru --improve > improved.jsonl
for pass in acoustic first second improved
do
  native/.venv/bin/tinyasr-ru score .cache/test/references.tsv "$pass.jsonl"
done
```

Use `CANDIDATE_DIR=/path/to/old/dist` with `--acoustic` to measure the previous greedy decoder. The button benchmark checks for identical first passes, so compare builds with different first passes in separate invocations. The ranking table is served from the pinned repository data in local tests.

Use the following commands to evaluate the dictionary, phrase context, frequency model and combinations on the same acoustic paths. The capture contains beam 5 readings, transcripts and word timings. Use the corresponding historical checkout to reproduce earlier four-path captures. Use test recordings and keep these files local. Each replay starts with empty recording memory. See [the ranking report](ranking/) and the [earlier study](improve/).

```sh
node scripts/benchmark-batches.mjs .cache/test 1 ru --candidates > .cache/paths.jsonl
node scripts/benchmark-ranking.mjs .cache/paths.jsonl ru .cache/ranking
for pass in base dictionary context memory model all
do
  native/.venv/bin/tinyasr-ru score .cache/test/references.tsv ".cache/ranking/$pass.jsonl"
done
```

### Use local weights

The browser expects the compressed `.tzf.gz` archive. The native tools expect an unpacked `.tzf`. To prepare the English, Russian and Ukrainian browser package once, leave `TINYASR_MODELS_DIR` unset for the first download.

```sh
mkdir -p .cache
node --input-type=module <<'JS'
import { writeFile } from 'node:fs/promises';
import { archive, spec } from './tests/pinned.mjs';
const pack = spec('ru');
await writeFile('.cache/' + pack.name + '.gz', await archive(pack), { flag: 'wx' });
JS
export TINYASR_MODELS_DIR="$PWD/.cache"
```

Skip the download if the archive already exists. The fixture loader checks its length and SHA-256 before serving it. The engine verifies the unpacked weights. In PowerShell, set `$env:TINYASR_MODELS_DIR = (Resolve-Path .cache).Path` after preparing the archive.

### Check ranking on new audiobook chapters

Download the two [LibriSpeech test archives](https://www.openslr.org/12/) to `.cache` and install the [native Python environment](../native/README.md#install-from-source). The [chapter builder](../scripts/prepare-librispeech.py) checks SHA-256, reads 16 kHz mono FLAC and sorts utterances within each chapter. It inserts 100 ms of silence between clips and joins the corresponding reference lines in the same order. The output folder must be new.

```sh
py=native/.venv/bin/python
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
for split in test-clean test-other
do
  dir=".cache/libri-$split"
  "$py" scripts/prepare-librispeech.py ".cache/$split.tar.gz" "$dir"
  CANDIDATE_DIR="$OLD_DIST" WORD_SCORES=1 BEAM=1 node scripts/benchmark-batches.mjs "$dir" 1 en --acoustic > "$dir/before.jsonl"
  WORD_SCORES=1 BEAM=1 node scripts/benchmark-batches.mjs "$dir" 1 en > "$dir/first.jsonl"
  WORD_SCORES=1 BEAM=4 node scripts/benchmark-batches.mjs "$dir" 1 en > "$dir/beam4.jsonl"
  node scripts/benchmark-batches.mjs "$dir" 1 en --improve > "$dir/improved.jsonl"
  for pass in before first beam4 improved
  do
    native/.venv/bin/tinyasr-ru score "$dir/references.tsv" "$dir/$pass.jsonl"
  done
done
```

Set `OLD_DIST` to the built `dist` directory of the earlier revision for the first command. Use the previous `target/sdk` directory only for the SDK runner. Each chapter supplies its own context, including across utterance boundaries. These scores are specific to the joined chapters.

## Live microphone

Build with `npm run standalone`. Install FFmpeg to generate the input. The app itself uses a Web Audio worklet. [The live runner](../tests/microphone-live.mjs) takes four eight-second excerpts from the English sample at 0, 1820, 52 and 1990 seconds. Chrome reads this WAV through a virtual microphone at normal speed. No physical microphone is used.

```sh
export CHROME_CHANNEL=chrome
REQUIRE_WEBGPU=1 node tests/microphone-live.mjs
REQUIRE_WEBGPU=1 node tests/microphone-live.mjs --background
CPU=1 node tests/microphone-live.mjs
node tests/microphone-live.mjs --standalone
node tests/microphone-live.mjs --long
node tests/microphone-live.mjs --public --cold
```

Default runs download the weights before recording. `--cold` starts with an empty cache. Local runs use the pinned test responses. `--public` visits GitHub Pages with real downloads in a fresh profile. `--long` loops the conversation for five minutes and takes the page offline at 26 seconds.

With `--background` the runner changes the document visibility signal while the second reader starts speaking. It checks that the live view stops refreshing, then shows the missing words and both labels when visible. The microphone, model workers and WAV export stay active. This simulates a visibility change without suspending the browser process.

For a continuous hour, run `node tests/microphone-hour.mjs --realtime`. This uses the full English example, switches to offline mode after ten seconds and logs the recording clock, visible speaker count, last paragraph start and active worker count at checkpoints. The second reader starts around 28:18. The test compares TXT including speaker labels with a fresh upload of the WAV. Omitting `--realtime` feeds the same hour through an accelerated Web Audio clock. Use this shorter check for buffer size and exact sample coverage.

The JSON row reports the actual backend, audio duration and five wall-clock intervals. `firstMs` and `secondSpeakerMs` start when recording begins. The first excerpt has about one second of silence and the second reader enters at eight seconds. `afterStopTextMs` ends at the first confirmed text in the result view. `afterStopAllTextMs` ends when all speech segments have been committed. `afterStopReadyMs` ends when both the document and the speaker groups are ready. All three start at the finish click. `model` is the displayed ASR compute time, including draft passes. Compare it separately from user-visible latency. The runner checks scroll behavior and compares timestamped TXT with a second transcription of the downloaded WAV.

### Word latency

[The word benchmark](../scripts/benchmark-live-words.mjs) runs the recording view, ASR and speaker models in Chrome. Install FFmpeg. Leave `TINYASR_MODELS_DIR` unset for automatic downloads or supply the [speech and speaker models](#combined-speech-and-speaker-processing). The runner feeds the same 16 kHz PCM to each build in 2,048-sample blocks at real speed. This isolates the time from recorded speech to readable words. It excludes microphone hardware, permission and downloads. Use the virtual microphone test above for the full capture path.

```sh
npm run build
export CHROME_CHANNEL=chrome
node scripts/benchmark-live-words.mjs webgpu 3 > words-webgpu.jsonl
node scripts/benchmark-live-words.mjs cpu 3 > words-cpu.jsonl
```

To reproduce the [comparison](verification.md#word-latency), set `BASELINE_DIR` to the built site from `a5fdb86` before running those two commands. The runner alternates the order of the two builds and checks equality within each language and backend. Use `CANDIDATE_DIR` for a build outside `dist`. Run one benchmark at a time with the computer awake. Each pair takes at least a minute per backend.

For the current 20-second clock, repeat each sequence three times in a single take with `--long`. This gives 40.2 s of Russian and 48 s of English, crossing several full windows. Compare with a separately built [16-second release](https://github.com/pfrankov/tinyasr-gpu/tree/273b6e8d8f115aed71cf1445600525eed1de8910).

```sh
export BASELINE_DIR=/path/to/previous/dist
export CHROME_CHANNEL=chrome
for backend in webgpu cpu; do
  node scripts/benchmark-live-words.mjs "$backend" 3 --long > "long-$backend.jsonl"
  node scripts/benchmark-live-words.mjs "$backend" 3 --long --load > "work-$backend.jsonl"
done
```

Use independent latency and load runs. The runner checks the final text, every cue, margins and speaker turns against an upload of the recorded WAV within each build. A change of window size can change the digest across builds. The latency comparison stops if the two versions match different word positions in the reference. Review those transcripts before comparing latency. The words shown during a draft never become reference material.

For the [20-second recording comparison](file-windows.md#live-speech), use `273b6e8` for the earlier build. Keep the machine free of other benchmarks. Match each pair by backend, input hash, language and pair number. Pool the matched positions across both languages for the median, arithmetic mean and nearest-rank 90th percentile. Sum browser CPU time and WebGPU pass time separately over the same audio duration. The two workloads can overlap. On macOS, set `TINYASR_MAC_COUNTERS=1` before the load runs to include the Chrome processes’ energy counters. Keep the CPU and GPU time columns separate from those counters.

- The 13.4 s Russian input combines the [FLEURS fixture](../tests/fixtures/ru.wav) and the first eight seconds of the [Russian White Nights recording](../tests/fixtures/white-nights-ru.opus). The 16 s English input combines eight seconds from the English example at 0 and 1,820 s. Both recordings change speakers.
- The script lists approximate word endings in milliseconds, marked by listening to the clips and inspecting the waveform. It aligns visible words in order, ignoring case and punctuation. Consecutive words can blend together, so the results describe these clips and have no sample-level precision.
- `firstMs` measures the delay from the marked end to the first frame in which the correct word reaches 50% opacity. `stableMs` starts at the same boundary and ends when the word stays correct through the final result. Early predictions count as zero delay. Scores cover words shared by the reference and final transcript. A word seen only at completion uses the completion time.
- Pool individual word delays for the median and 90th percentile. Divide the sum of `singles` by the sum of `updates` to measure how often the draft gains exactly one word. This counts text changes before the fade. Revisions that keep or reduce the word count are excluded.
- `computeMs` includes provisional ASR passes. `stopMs` measures time from end of input to the final speech and speaker results. Check `maxInputLatenessMs` for delays feeding the audio. Each run compares all segments, word scores, timing and speaker turns against a separate WAV transcription. `input` and `output` contain SHA-256 digests of the PCM and result.

<a id="live-load"></a>
### CPU and GPU work during recording

Use the same prerequisites as for [word latency](#word-latency). To reproduce the [resource comparison](verification.md#live-efficiency), build [1e036ee](https://github.com/pfrankov/tinyasr-gpu/commit/1e036eeb5b18384f4a4de6045e2dcbf9efca5d70) in a separate checkout and point `BASELINE_DIR` at its `dist`. Omit that variable for a single build. Run the commands sequentially.

```sh
export CHROME_CHANNEL=chrome
export BASELINE_DIR=/path/to/previous/dist
node scripts/benchmark-live-words.mjs webgpu 3 --load > load-webgpu.jsonl
node scripts/benchmark-live-words.mjs cpu 3 --load > load-cpu.jsonl
node scripts/benchmark-live-encoder.mjs ru 10 > fixed-webgpu.jsonl
node tests/live-encoder.mjs webgpu ru
node tests/live-encoder.mjs cpu ru
```

Each load run starts with a fresh page and a WAV transcription to warm the models. The timed interval covers the first request for live transcription through the last speaker and speech results, including pauses and time after Stop. PCM arrives in real time. The harness bypasses the physical microphone and audio driver. The recording view is active. Run the word timing test separately, without the [profiling hooks](../scripts/live-load.mjs).

On the M4 Pro we also sampled the CPU counters macOS reports for the same Chrome processes. To include them in the load runs, build the [optional helper](../scripts/live-counters.c) and set the variable before running the two `--load` commands.

```sh
mkdir -p target
clang -O2 scripts/live-counters.c -o target/live-counters
export TINYASR_MAC_COUNTERS=1
```

The helper takes two snapshots with `proc_pid_rusage`. Subtracting them gives retired `instructions`, CPU `cycles` and the change in the system's process energy counter `energyNJ`. These counts help interpret changes in CPU time when clock rates vary. They do not measure the power drawn by the whole computer or isolate the energy used by the graphics chip.

For a longer power check, use `node scripts/benchmark-live-words.mjs webgpu 2 --sustained > meeting.jsonl`. Each take repeats the 32-second conversation with pauses three times. Two pairs run in the order before, after, after, before. To repeat the Mac series, use `4` for the pair count. The runner verifies the same WAV output and collects browser CPU time. It leaves GPU command recording untouched so a separate sampler can observe the application.

On Apple silicon, start [macmon](https://github.com/vladkens/macmon#json-output) in a separate terminal just before the sustained run. For example, `macmon pipe -i 500 -s 2000 > sensors.jsonl` captures 1,000 seconds. Compare the sensor timestamps with `startedAtMs` and `startedAtMs + durationMs` in Unix milliseconds. Omit the first and last second of each recording to exclude samples straddling the boundaries. Average each signal over the remaining samples, then average the takes per build. Other applications, clock frequencies and thermal conditions affect these whole-machine readings. Record the machine and browser version with the results.

On Windows with an NVIDIA GPU, start [NVIDIA System Management Interface](https://docs.nvidia.com/deploy/nvidia-smi/index.html) in a second terminal. Stop it with Ctrl+C when the benchmark exits. Convert the local timestamps to Unix milliseconds before applying the same averaging method. The power reading covers the graphics board, including other GPU clients.

```powershell
nvidia-smi --query-gpu=timestamp,power.draw,clocks.current.graphics,utilization.gpu,temperature.gpu --format=csv,noheader,nounits -lms 500 > board.csv
```

| Input | What it measures |
| --- | --- |
| `speech` | The same Russian and English inputs as the word timing test. |
| `room` | 16 s of deterministic quiet noise with a 100 Hz and a 173 Hz tone. |
| `pauses` | Both English readers with 6 s of noise between them and 10 s at the end. |
| `background` | 32 s of English speech, with the SDK's `previewEnabled` set to false. The earlier build ignores that property and continues drafting. This compares scheduling policies. Chrome itself stays visible. |

If another workload interrupts a comparison, exclude the affected measurement and repeat it. Set `LIVE_CASE` to `speech-ru`, `speech-en`, `room`, `pauses`, `background` or `meeting` and `LIVE_PAIR` to the original pair number. For example, `LIVE_CASE=pauses LIVE_PAIR=2 node scripts/benchmark-live-words.mjs webgpu 3 --load` runs the second pair in reverse order, with both warm-ups.

For separate launches, omit `BASELINE_DIR` and run each build as `CANDIDATE_DIR`. Label the outputs by build, since a single-build run always reports `after`. Alternate the order between pairs. Verify matching browser versions, input and output hashes before calculating a difference.

For each backend, compare matching `input` digests in alternating order and verify identical `output` digests within each build. Sum times over equal amounts of audio. Divide total time by the number of runs for cost per recording. Divide it by total recorded time for cost per second.

- `cpuMs` sums the change in CPU time across processes in the isolated Chrome instance, including the renderer, browser, utility processes and GPU process. Multiple threads can run at once. This includes the overhead of the timing hooks in profiled runs.
- WebGPU needs the adapter's `timestamp-query` feature. `gpuMs` sums the measured durations of compute passes on the speech and speaker devices. `devices` gives each worker's breakdown, including passes rounded to zero. `groups` counts dispatched workgroups. Workgroups vary in cost, and passes can overlap. Neither metric covers graphics rendering or data transfers.
- `drafts` counts speech previews. `voiceUpdates` counts analyzed batches, including complete observations. A faster model may fit more previews into a second. Keep the timing and output checks alongside the resource numbers. These counters cannot tell you the temperature or power draw of the laptop.

The [fixed schedule](../scripts/benchmark-live-encoder.mjs) isolates GPU encoder work. It requires both builds. Each sees the same 16 growing windows from 160 ms to 16 s, starting 17,600 samples into the repeated [Russian fixture](../tests/fixtures/ru.wav). Warm-up checks a SHA-256 digest of every projection against the other build. The timed pairs alternate order, clear the live cache between takes and read the timestamp queries once at the end. Take the median of the `gpuMs` array. This measurement excludes the decoder, speaker grouping, display, microphone clock and transfers.

The [encoder check](../tests/live-encoder.mjs) also compares full and cached projections bit for bit, along with tokens, timestamps and score margins. It includes a shortened window, modified samples, two consecutive takes and a WebGPU file batch between live passes. It checks the parameter upload size and forces device loss during a live pass in Auto. The retry and following projection must match fresh CPU results.

Both encoder commands read the pinned `.tzf.gz` archive from `TINYASR_MODELS_DIR` (default `.cache`). Use `am` instead of `ru` to exercise the Zapformer architecture.

<a id="reading-latency"></a>
## Time to readable text

Run the actual app with its automatic speaker analysis. This example starts with a fresh page per language, then reuses the same recognizer for four warm runs.

```sh
npm run standalone
for lang in en ru
do
  CHROME_CHANNEL=chrome REQUIRE_WEBGPU=1 PAGE_LANGUAGE="$lang" \
    node tests/long.mjs --example --example --example --example --example
done
```

Read `latencyMs` in each result. The test observes DOM changes from the click to the first, seventh and twentieth paragraphs, **New file** and final labels. Separate the first run and compare medians for each field. The sample and pinned weights are local. A DOM update can precede the next screen refresh. The test also compares every line with both copy and TXT.

To isolate the effect of opening a picker or focusing the sample, use a fresh offline page with saved weights for each call. Compare the reported `focusBeforeClick` separately from click-to-text time. The second command deliberately gives the app 1.5 seconds of lead time. Include that time when comparing from first intent.

```sh
STANDALONE=1 PAGE_LANGUAGE=en node tests/long.mjs --example
STANDALONE=1 PAGE_LANGUAGE=en SAMPLE_LEAD_MS=1500 node tests/long.mjs --example
```

To include the real network in a first visit, run `PAGE_LANGUAGE=en node tests/long.mjs --public --example --example`. This opens GitHub Pages in a new profile with no request interception. Wall times start at the click and include the sample and model transfers on the first call. The second call reuses the engine. The test checks that each model downloads once. Report these measurements separately from the offline series.

## Parallel model downloads

Use a fresh browser profile. In the Network panel, keep the network log and select the recording language. Wait for the total download size to appear. Open the picker without choosing a file, or drag a single file over the page without dropping it. The app requests all missing files together. A Hugging Face redirect and the final CDN response belong to the same download.

| Recording language | Speech | Speakers | Search | Word table | Total with empty cache |
| --- | ---: | ---: | ---: | ---: | ---: |
| English | 1 | 2 | 2 | 1 | 72.0 MB |
| Russian | 1 | 2 | 2 | 1 | 76.1 MB |
| Ukrainian | 1 | 2 | 2 | 1 | 79.2 MB |
| German | 1 | 2 | 2 | 1 | 78.0 MB |
| French | 1 | 2 | 2 | 1 | 77.7 MB |
| Amharic | 1 | 2 | 0 | 0 | 66.6 MB |

The selected word table has high priority alongside speech. A browser with the previous speech checkpoint only needs the new word table to update recognition. The first pass uses it for completed windows. Live drafts bypass ranking. **Improve** reuses the same weights. The built-in demo also fetches its own reference and scoring worker. Neither is needed for an upload.

Timing starts at the click or first file entry. Record the time of each fetch separately from the time spent deciding which file to choose. When the cache check has finished, the picker handler can start missing requests synchronously. If the page has lost focus, it rechecks storage. The speech download has high priority and background search has low priority. The browser decides how to schedule transfers and whether to use the anonymous preconnect hints. Opening the page, changing the language and hovering over a sample do not fetch weights.

The app lets the browser start all responses, then briefly slows background reads. It measures incoming speech bytes and removes that preference if throughput fails to improve by 25%, speech stalls for 900 ms or the total wait reaches 12 seconds. When speech benefits, speaker files can stay ahead of background search for up to 2.5 seconds within that limit. An explicit search removes the delay. The browser can continue buffering throughout.

The [browser check](../tests/preload.mjs) holds all model responses to establish concurrency. With real fixtures it releases speech first and checks that the transcript is usable while other downloads are pending. Use the same [local speech archive](#use-local-weights) as above, then run the following commands.

```sh
npm run standalone
node tests/preload.mjs --no-models
node scripts/cache-speakers.mjs --with-search
TINYASR_MODELS_DIR=.cache node tests/preload.mjs
TINYASR_MODELS_DIR=.cache node tests/preload.mjs --standalone
```

The first check intercepts all model URLs and requires no saved weights. For a real connection check, inspect the timing of each response in a fresh profile. DNS and TLS may finish before the gesture. A browser can also defer the connection until it receives a request. Keep network timings separate from speech model speed.

## Word review and learning

The [word review benchmark](../scripts/benchmark-review.mjs) loads the Russian and English *White Nights* files as ordinary uploads in Chrome with WebGPU. It checks that the transcript, timestamps and speaker labels stay identical across passes and that the review count matches the actual underlines. Use the [local speech archive](#use-local-weights) to avoid downloading the same weights on each run.

```sh
npm run build
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
node scripts/cache-speakers.mjs --with-search
node scripts/benchmark-review.mjs 5 > word-review.csv
```

Set `BASELINE_DIR` to another built site with the same pause detector and expected transcript. The runner alternates the two sites, each with its own browser storage. It accepts one to seven measured passes per language. Run 0 starts with an empty profile and populates the vocabulary. Use later runs for warm medians.

For the [archived review comparison](https://github.com/pfrankov/tinyasr-gpu/blob/693c94d34ad49013fc9021ff9176fbfdf38d6b66/docs/benchmarks.md#word-review-and-learning), run the script from `693c94d` against `ea44149`. Both used 277 Russian paragraphs. The same recording now produces 279 paragraphs. The [accuracy and queue benchmark](optimization/reproduce.md) can compare different cuts.

`model_ms` contains only ASR computation. `word_review_ms` times the final spelling check, local learning and any immediate text update. The two times from file selection end at the reviewed text (`text_ready_ms`) and the complete document with speaker labels (`app_ready_ms`). The script records counts and a digest, leaving the actual words out of the CSV. See [review precision and recall](recognition.md#word-review-results) for the separate comparison with human references.

### On-demand spelling choices

Use the [Russian FLEURS corpus](#corpora-and-accuracy) and a standard beam-1 run with word scores. Run from the repository root with the Chrome and model paths above. Replace `test` with `dev` throughout for the development split.

```sh
BEAM=1 WORD_SCORES=1 node scripts/benchmark-batches.mjs .cache/test 1 ru > .cache/beam-1.jsonl
node scripts/benchmark-choices.mjs .cache/test .cache/beam-1.jsonl
```

The [choice benchmark](../scripts/benchmark-choices.mjs) reopens each selected WAV with the built SDK. It measures one word at a time and verifies the original first-pass spelling and score. `first` and `any` count reference matches at rank one and anywhere in the list. [Results and selection criteria](recognition.md#how-often-was-the-right-spelling-offered) explain which errors qualify.

## Measuring file startup

The Russian control is [White Nights](../tests/fixtures/white-nights-ru.opus). Use the [file startup benchmark](../scripts/benchmark-startup.mjs) for the time someone waits after choosing or dropping a file. The [comparison](startup.md) includes model transfer, decoding, speech recognition and automatic speaker labels. The in-app multiplier continues to measure speech computation only.

Prepare the [local speech archive](#use-local-weights) first. These commands time the current app. For the [archived two-build comparison](https://github.com/pfrankov/tinyasr-gpu/blob/97b92981efdf52f987ce6db7816f5ddcc1f99683/docs/benchmarks.md#measuring-file-startup), run the script from `97b9298` against `817f8a4`. That study predates the change to Russian pause detection.

```sh
npm ci
npm run build
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
node scripts/cache-speakers.mjs --with-search
unset BASELINE_DIR CANDIDATE_DIR
node scripts/benchmark-startup.mjs ru 3000 100 4 > picker.jsonl
node scripts/benchmark-startup.mjs ru 0 100 4 > drop.jsonl
node scripts/benchmark-startup.mjs en 3000 100 2 > english.jsonl
node scripts/benchmark-startup.mjs ru 3000 40 2 > slower.jsonl
node scripts/benchmark-startup.mjs ru 3000 1000 4 > gigabit.jsonl
```

The arguments select the recording language, picker delay in milliseconds (zero drops immediately), shared throughput in Mbit/s and number of pairs. Set `CANDIDATE_DIR` to use another build in place of `dist`. For a paired run, set `BASELINE_DIR` to the matching control build. Use the same compiler, language settings and pause detector on both sides. On Windows set the directories using PowerShell environment variables and run the same Node commands.

Each pair reverses the order of the two builds. Each build gets a fresh browser context, then a second run after reloading the page with saved weights. A loopback server serves the five pinned files with a 50 ms response delay and shares the byte budget across writable connections. The browser runs the actual WebGPU models and indexes the transcript. This controls network variation but cannot predict CDN response times.

Each JSON line records milliseconds. Compare medians separately by browser, language, rate, gesture and cache state. `selectionMs` runs from the gesture to the selected file. `firstMs`, `textMs` and `readyMs` start at selection and end at the first paragraph, all text and the final speaker result respectively. `wallMs` includes selection. `searchMs` starts when the first phrase is pasted and ends at the highlighted result after layout. The runner checks the paragraph count, the digest of timestamped text and visible speaker assignments, the semantic match time and the exact set of model requests.

## Transcript search

Build the browser app and run the [search test](../tests/search.mjs) on both one-hour samples. The test uses the same input handler and worker as the app. It opens a short Russian upload first to cache the standard word table for an offline file change. The demos skip that table.

```sh
npm run standalone
CHROME_CHANNEL=chrome node tests/search.mjs --benchmark
CHROME_CHANNEL=chrome node tests/search.mjs --standalone --benchmark
CHROME_CHANNEL=chrome node tests/search.mjs --public --benchmark
```

For a local run with `TINYASR_MODELS_DIR` set, first [prepare the speech archive](#use-local-weights) and run `node scripts/cache-speakers.mjs --with-search`. Without that variable the test fetches the pinned files. The public run uses GitHub Pages with no request interception.

Each JSON record gives the browser version, query count, sorted `times` in milliseconds, median, 95th percentile and expected and actual timestamps per query. The [query set](../tests/fixtures/search.json) anchors each target to the spoken passage in seconds. The runner finds the current paragraph containing that instant, so it can compare builds with different pause choices. It warms the index, disconnects the browser and repeats the queries five times. Each measurement starts at the input event and ends when the result list is ready and the highlighted row's layout is read. Downloads, initial indexing, navigating between results and waiting for a display refresh are outside this timer.

The separate `startup` array covers six searches from a cleared field with a new worker and saved weights. The test focuses the field, then pastes a paraphrase immediately or after 300 ms. Compare `answerMs` for each condition. Add the actual `focusMs` to time from focus. The current Russian query `чаепитие на берегу` must land on 42:30. The English query `crying girl` must land on 12:30.

For a positive query check whether any manually chosen target appears in the list. An empty target list means the query should return nothing. This small set was used during tuning. Report negative results separately and inspect the extra passages before drawing conclusions about quality. See [reference results](verification.md#transcript-search).

## Combined speech and speaker processing

Pass `--speakers` after the run count to measure the mode used by Instant Voice to Text. It decodes the recording once and requests the playback source. The optional final argument is a reference RTTM for scoring. Run from the repository root with the same Node, Rust and browser setup as above.

```sh
npm run sdk
export CHROME_CHANNEL=chrome
node scripts/benchmark.mjs webgpu web/example-en.opus en 3 --speakers
node scripts/benchmark.mjs cpu meeting.mov en 1 --speakers
node scripts/benchmark.mjs webgpu meeting.mp4 en 3 --speakers meeting.rttm
```

Without `TINYASR_MODELS_DIR` the browser downloads the language and voice models during warm-up. For local weights set that variable to the directory containing the verified language `.tzf.gz`, `segmentation.onnx` and `embedding.onnx`. See [speaker model preparation](#speaker-diarization).

Measure from the call to `transcribe()`. `firstTextMs`, `sevenPhrasesMs` and `twentyPhrasesMs` mark the first, seventh and twentieth nonempty text events. Short files can omit later marks. These measurements also work without speakers. `firstAnalysisMs` is the first completed voice-model batch. `soundtrackMs` marks the video WAV becoming available. `transcribedMs` records when the ASR text is complete. `computeMs` and `voiceMs` measure the two overlapping model workloads independently. Never add them. `totalMs` includes decoding, any remaining model setup, grouping and callbacks.

For a version comparison, run the same benchmark script against each built `target/sdk/tinyasr.mjs`. Use identical input bytes, backend and worker limits. Restart the browser between series and reverse the order of the builds in the second series. Check `sha256`, `timingSha256` and `turnsSha256` for the same device and backend. They cover the transcript, the segment and word timing JSON, and the complete list of speaker turns. Hashing runs outside the timer.

The [combined runs](diarization.md#combined-processing) used an hour of English, with a looping test pattern and the existing audio sample. To generate that MP4 locally with FFmpeg, run the following in an empty scratch directory with `REPO` set to the absolute path of the checkout. This is a fixture generator only.

```sh
ffmpeg -f lavfi -i testsrc2=s=320x180:r=15:d=5.4 -an -c:v libx264 -g 15 -threads 2 -preset ultrafast -pix_fmt yuv420p silent.mp4
ffmpeg -threads 2 -stream_loop -1 -i silent.mp4 -i "$REPO/web/example-en.opus" -t 3600 -map 0:v -map 1:a -c:v copy -c:a aac -ar 48000 -ac 1 -b:a 64k hour.mp4
```

To exercise offsets beyond 4 GiB with the same AAC packets, create a larger video track. Allow about 5 GB of extra disk space. Encoded sizes can vary by FFmpeg version.

```sh
ffmpeg -f lavfi -i testsrc2=size=960x540:r=30:d=3 -an -c:v libx264 -preset ultrafast -crf 5 -threads 2 -g 30 -pix_fmt yuv420p dense-loop.mp4
ffmpeg -stream_loop -1 -i dense-loop.mp4 -i hour.mp4 -t 3600 -map 0:v -map 1:a:0 -c copy dense.mp4
```

For each of the six [VoxConverse test files](diarization.md#accuracy-on-larger-groups), use the same reference with the original WAV and its AAC version. Substitute the recording ID for `nitgx`.

```sh
ffmpeg -f lavfi -i color=c=0x18274D:s=96x64:r=5 -i nitgx.wav -map 0:v -map 1:a -shortest -c:v libx264 -threads 2 -preset ultrafast -g 50 -c:a aac -ar 48000 -b:a 96k -movflags +faststart nitgx.mp4
```

## Speaker diarization

Run the [speaker benchmark](../scripts/benchmark-speakers.mjs) against the same `target/sdk/tinyasr.mjs` as above. It loads no ASR weights. An optional fourth argument supplies a single-recording [RTTM](https://github.com/nryant/dscore#rttm) reference for scoring after inference.

```sh
npm run sdk
export CHROME_CHANNEL=chrome
node scripts/cache-speakers.mjs
export TINYASR_MODELS_DIR="$PWD/.cache"
node scripts/benchmark-speakers.mjs webgpu web/example-en.opus 3
node scripts/benchmark-speakers.mjs cpu web/example-en.opus 3
node scripts/benchmark-speakers.mjs webgpu meeting.wav 3 meeting.rttm
SPEAKERS=8 node scripts/benchmark-speakers.mjs webgpu meeting.wav 3 meeting.rttm
```

Use the last two commands with a local recording and matching reference. `SPEAKERS` is an explicit prior. Leave it unset for an automatic count. The reference is never passed to the SDK. Set `BROWSER=webkit` or `BROWSER=firefox` to test a Playwright engine. Choose `auto` to allow CPU recovery and record the actual `backend`. `CPU_WORKERS` limits the CPU worker pool, from 1 to 6.

The runner warms the model cache with the short test WAV, then makes 1–10 independent SDK calls. It checks the hash of the speaker turns on every repeat. Compare median `computeMs` for model and clustering speed, `elapsedMs` for the worker pipeline, `totalMs` for the whole call and `regroupMs` for revising a count. The [diarization report](diarization.md) defines the error metric and lists the input sources.

For an independent kernel check, run `uv run scripts/verify-speakers.py`. On a Mac, use `SPEAKER_GPU=metal uv run scripts/verify-speakers.py` to include the GPU. This optional test uses ONNX Runtime to generate reference outputs for the checked-in fixture. The browser runs the Rust and WGSL implementations directly.

## Native Rust CLI

Build with `make cli` or use Cargo directly. The CLI caches missing weights in `.cache/`. These examples keep the warm-up and three measured calls in the same process.

```sh
cargo build --locked --release --features cli,cuda --bin tinyasr
./target/release/tinyasr --lang ru --fetch
./target/release/tinyasr --backend metal --lang ru --jsonl tests/fixtures/ru.wav web/example.opus web/example.opus web/example.opus
```

On Windows, use the native executable.

```powershell
.\target\release\tinyasr.exe --backend dx12 --lang ru --jsonl tests/fixtures/ru.wav web/example.opus web/example.opus web/example.opus
.\target\release\tinyasr.exe --backend vulkan --lang en --jsonl tests/fixtures/ru.wav web/example-en.opus web/example-en.opus web/example-en.opus
```

Choose `cpu` for a CPU run or `amd` to require an AMD Vulkan adapter. Discard the 5.4-second row. Verify each remaining `duration_s` is 3600 and compare `text`, `empty_ranges_s` and `segments`. Use `compute_s` for model time. The CLI starts `elapsed_s` after opening the file, reading the first window and loading the engine. Diagnostic messages go to stderr. Redirect stdout to keep the JSON Lines locally.

### Native Improve

For CUDA, build the Rust CLI with `cargo build --release --locked --features cli,cuda --bin tinyasr`. Install an NVIDIA driver and make CUDA 12 NVRTC and cuBLAS available to the process. The libraries are opened only on an explicit CUDA request. Use `--improve` with any supported backend to run both passes. Keep the same file, language and backend when comparing results.

```powershell
.\target\release\tinyasr.exe --backend cuda --lang ru --improve --jsonl web/example.opus
.\target\release\tinyasr.exe --backend cuda --lang en --improve --jsonl web/example-en.opus
```

For `--improve`, `processing_s` measures the complete recognition call after the source is decoded. It includes reading the local PCM buffer, window selection, features, ranking, both passes and selected checks. `feature_s` and `compute_s` isolate feature extraction and the acoustic model plus decoder. `elapsed_s` includes buffering the source after the first input block and excludes model setup. The [matched RTX 4090 test](demo-native.md#reproduce-the-benchmark) uses already resident PCM for every model. It records a separate warm-up before reporting the median and speed.

For native Rust callers, `quality::Audio::from_samples` borrows 16 kHz mono floats. Load a `quality::FileRecognizer` once per language and call `transcribe` with `quality::Options { improve: true, ..Default::default() }`. Supply newline-separated `terms` for acoustic hints or known `SpeakerTurn` intervals in seconds for quiet cuts near speaker changes. The engine checks the signal before moving a boundary. It accepts optional turns and does not run a diarization model itself. The CLI needs no side files or extra speech weights for review.

## Specialized native backends

The Russian package requires Python 3.12 and [uv](https://docs.astral.sh/uv/). Choose one of `make cuda` on Linux x86-64 with NVIDIA, `make metal` on Apple Silicon or `make coreml` for Metal plus Core ML. These targets install the pinned package, prepare `.cache/en-ru-uk.tzf` and check a short fixture. See the [platform requirements](../native/README.md).

Use the archived Russian *White Nights* fixture to reproduce the published measurements. Prepare a mono PCM16 WAV at 16 kHz once. File conversion and model setup stay outside inference timing. Use the same WAV on every host.

```sh
mkdir -p .cache
ffmpeg -nostdin -n -v error -i tests/fixtures/white-nights-ru.opus -ac 1 -ar 16000 -c:a pcm_s16le -bitexact .cache/ru-1h.wav
native/.venv/bin/python - <<'PY'
from hashlib import file_digest
from pathlib import Path
import wave
p = Path('.cache/ru-1h.wav')
with wave.open(str(p)) as w:
    assert (w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()) == (1, 2, 16000, 57600000)
for path in (p, Path('.cache/en-ru-uk.tzf')):
    with path.open('rb') as f:
        print(path.name, file_digest(f, 'sha256').hexdigest())
PY
```

Check the printed SHA-256 values before comparing machines.

| Input | SHA-256 |
| --- | --- |
| WAV used on both machines in the [published native comparison](verification.md#model-only) | `09efba3430145dd3c13257f54a16019085c9c33ca6685e0a995e841fa1c44c1a` |
| Same Opus converted by the command above with FFmpeg 9.0.2 on Apple Silicon | `ca65a539f59b0d90125bd039cff5de1d71c9d8c606d091753b1aaa45dd91d23a` |
| Unpacked model | `78ab8bfdf294829dcc804ec9403283bb9ce4e69483ea59812c49ea5934b7ee69` |

Decoder builds can round samples differently. In the two WAVs above, 29,752 of 57,600,000 samples differ by one PCM unit. This can change the transcript hash. For a new comparison, convert once, copy the resulting WAV to each host and verify that the hashes match across hosts.

### Model only

The [native model runner](../scripts/benchmark-model.py) takes a single nonempty mono PCM16 WAV at 16 kHz, up to one hour long. It runs a full reference pass, materializes acoustic features, warms up the encoder and decoder, then measures 1–11 complete passes. Each decoder group is synchronized at both boundaries. Input decoding, feature extraction, loading, warm-up, output checks and report writing are outside the timer.

**NVIDIA CUDA** on Linux or in WSL2

```sh
native/.venv/bin/python scripts/benchmark-model.py .cache/ru-1h.wav --device cuda --repeat 7
native/.venv/bin/python scripts/benchmark-model.py .cache/ru-1h.wav --device cuda --serial --repeat 3
```

**MacBook Pro** with Metal, MLX and Core ML

```sh
native/.venv/bin/python scripts/benchmark-model.py .cache/ru-1h.wav --device metal --repeat 7
native/.venv/bin/python scripts/benchmark-model.py .cache/ru-1h.wav --device metal-ane --repeat 7
native/.venv/bin/python scripts/benchmark-model.py .cache/ru-1h.wav --device metal-ane --profile full-rate --repeat 7
native/.venv/bin/python scripts/benchmark-model.py .cache/ru-1h.wav --device metal-ane --profile fast --chunk 9 --repeat 7
```

The JSON record contains the individual model times in `compute_s`, `best_s`, `median_s`, `best_x` and `median_x`, the actual card and configuration, sample and segment counts, and three SHA-256 digests. The benchmark fails on gaps, missing segments, an empty reference segment or any mismatch against the reference for that configuration.

The `fast` profile uses adaptive frame spacing. On the reference hour, only a 9-second limit passed all the strict checks in a sweep from 8 through 16 seconds. This is specific to that input. For comparisons at the original frame rate, use `full-rate`. An empty segment can also be silence. Inspect the reported interval before treating it as an accuracy failure.

### File and resident PCM

Use a fresh output directory for each command. Each run includes feature extraction, recognition, ordering and JSONL output. File mode also includes reading, splitting and uploading the audio. `--preload-pcm` puts waveform preparation outside the timed interval. Both modes exclude a full initial warm-up pass.

```sh
asr=native/.venv/bin/tinyasr-ru
"$asr" bench .cache/ru-1h.wav .cache/metal-file --model .cache/en-ru-uk.tzf --device metal --repeat 5 --strict
"$asr" bench .cache/ru-1h.wav .cache/full-rate --model .cache/en-ru-uk.tzf --profile full-rate --repeat 5 --strict
"$asr" bench .cache/ru-1h.wav .cache/fast-pcm --model .cache/en-ru-uk.tzf --profile fast --chunk 9 --preload-pcm --repeat 5 --strict
```

On NVIDIA, use `--device cuda` without an Apple profile. To reproduce the original one-hour resident CUDA series, use `--repeat 3 --preload-pcm --strict` twice in separate processes. For the standard hybrid on Apple Silicon, use `--device metal-ane` with no profile. For the file counterpart of a resident test, omit `--preload-pcm` and change the output directory.

Read `summary.json` in each result directory. `measured[].sec` contains per-run wall times. `per_hour` is combined throughput. Check `initial_matches_measured` when applicable, `identical_measured_outputs`, `all_files_nonempty` and `all_parts_nonempty`. A strict failure leaves the report on disk for diagnosis. Check `empty_ranges_s` in the JSONL output.

## Corpora and accuracy

The native package prepares and verifies the pinned datasets. Start in a fresh directory for each dataset. To test the browser, build the website and prepare the [local compressed weights](#use-local-weights) first.

```sh
npm run build
export TINYASR_MODELS_DIR="$PWD/.cache"
asr=native/.venv/bin/tinyasr-ru
"$asr" corpus fleurs-test .cache/test
node scripts/corpus.mjs webgpu .cache/test/audio > .cache/webgpu-test.jsonl
node scripts/corpus.mjs cpu .cache/test/audio > .cache/cpu-test.jsonl
node scripts/benchmark-batches.mjs .cache/test 3 ru > .cache/batch-test.jsonl
"$asr" score .cache/test/references.tsv .cache/batch-test.jsonl
"$asr" score .cache/test/references.tsv .cache/webgpu-test.jsonl
"$asr" score .cache/test/references.tsv .cache/cpu-test.jsonl
"$asr" compare .cache/webgpu-test.jsonl .cache/batch-test.jsonl
"$asr" compare .cache/webgpu-test.jsonl .cache/cpu-test.jsonl
```

Replace `test` with `dev` for FLEURS development data. The [per-file runner](../scripts/corpus.mjs) makes one SDK call per WAV. The [batch runner](../scripts/benchmark-batches.mjs) packs windows across files and checks input hashes, output order, lengths and repeatability. It writes one prediction per file to stdout and timing records to stderr. Exclude the record with `warmup: true`. The duration numerator for the batch rate is `nonempty_s`.

For live **quality** checks, use `--live` on short mono recordings. The runner delivers part of each recording, waits for a real draft, then supplies the remaining samples and finishes. This exercises the same PCM16 conversion as the microphone. Delivery is accelerated, so use the [word latency test](#word-latency) for timings.

With `BASELINE_DIR` pointing at the earlier site's build and the new site in `dist`, compare the Russian FLEURS development split as follows. Substitute `cpu` for `webgpu` to check the CPU path.

```sh
asr=native/.venv/bin/tinyasr-ru
"$asr" corpus fleurs-dev .cache/live-dev
CANDIDATE_DIR="$BASELINE_DIR" node scripts/corpus.mjs webgpu .cache/live-dev/audio --live > .cache/live-before.jsonl
node scripts/corpus.mjs webgpu .cache/live-dev/audio --live > .cache/live-after.jsonl
"$asr" score .cache/live-dev/references.tsv .cache/live-before.jsonl
"$asr" score .cache/live-dev/references.tsv .cache/live-after.jsonl
"$asr" compare .cache/live-before.jsonl .cache/live-after.jsonl
```

Check that every `partialCount` is positive. For each filename the same `segmentSha256` means the complete segment JSON matched, including text, token offsets, word timing and score margins. Compare within a backend because the segment also records the backend name.

For Balalaika, use the original WAV set. Its reference transcripts are machine-generated. Use FLEURS to measure word error rate against human references.

```sh
"$asr" corpus balalaika-wav .cache/balalaika
node scripts/benchmark-batches.mjs .cache/balalaika 3 ru > .cache/batch-bal.jsonl
```

The archived WAV set has `inputSha256` equal to `523b1ba8e1ed83b1db5350442d06df995e976091dc201b37016a442e282b7714`. A different set of files is a separate experiment.

### Compare RTX 3090 and RTX 4090

Use the [NVIDIA protocol](../native/docs/benchmark.md#nvidia-cuda). The reference setup uses local tmpfs for inputs and outputs. Each long-form measurement runs six passes over 193 WAV files. Each FLEURS split uses one pass after warm-up. Score all utterances, including those with empty segments.

```sh
asr=native/.venv/bin/tinyasr-ru
"$asr" corpus fleurs-dev .cache/dev
"$asr" bench .cache/balalaika .cache/cuda-wav --model .cache/en-ru-uk.tzf --device cuda --repeat 3 --cycles 6 --strict
"$asr" bench .cache/balalaika .cache/cuda-pcm --model .cache/en-ru-uk.tzf --device cuda --repeat 3 --cycles 6 --preload-pcm --strict
"$asr" bench .cache/test .cache/cuda-test --model .cache/en-ru-uk.tzf --device cuda --repeat 1
"$asr" bench .cache/dev .cache/cuda-dev --model .cache/en-ru-uk.tzf --device cuda --repeat 1
```

The RTX 4090 comparison repeated this series in the order PCM, WAV, dev, test with fresh result directories. The RTX 3090 numbers come from the [archived reports](../native/benchmarks/). Check the model digest, corpus digest, versions and batch settings when comparing. To match the archived Apple Silicon tests, follow the [Metal and Core ML protocol](../native/docs/apple.md) and [profile-specific settings](../native/docs/performance.md). Those tests used a different M4 Pro configuration.

## Recalculate the results

The [CSV](benchmarks.csv) contains 448 timed measurements and 40 rejected runs. The first eight columns identify a comparison group. Warm-ups and the first cold call in each app series are excluded. Each per-file SDK row for Balalaika sums 193 separate calls. The CUDA corpus rows count all passes in the measured batch.

- `timer` identifies the measurement in `measured_s`. Use `model` for inference, `queue` for native throughput and `full call` for the early SDK measurements. Where recorded, `full_call_s` gives the whole browser call separately.
- `audio_s` is the amount of audio counted by that protocol. `speed_x` is a rounded display value. Use the seconds columns for calculations.
- `status=rejected` identifies failed strict checks on the one-hour recording. These rows keep the times and empty segment counts for diagnosis and have no speed value. The FLEURS accuracy tests retain every utterance, including empty segments, when calculating `wer_pct`. Blank fields indicate missing or inapplicable data.

This example uses only the Python standard library. It prints the paired browser results for the current SDK. Change the filter to select another experiment. Keep different hardware, configurations, inputs and timers in separate groups.

```sh
python3 - <<'PY'
import csv
from collections import defaultdict
from statistics import median

groups = defaultdict(list)
with open('docs/benchmarks.csv', encoding='utf-8', newline='') as f:
    for row in csv.DictReader(f):
        if row['status'] != 'measured':
            continue
        if row['experiment'] != 'Browser SDK' or row['configuration'] != 'Batched':
            continue
        key = tuple(row[k] for k in ('runtime', 'machine', 'experiment', 'backend',
                                     'configuration', 'input', 'language', 'timer'))
        groups[key].append((float(row['audio_s']), float(row['measured_s'])))

for key, runs in groups.items():
    audio, times = zip(*runs)
    assert max(audio) - min(audio) < 0.001
    print(' / '.join(key), f'n={len(times)}', f'best={audio[0]/min(times):,.0f}×',
          f'median={audio[0]/median(times):,.0f}×', f'combined={sum(audio)/sum(times):,.0f}×')
PY
```
