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

The [browser workloads](web-performance.md) record each input and machine
separately. For CPU measurements include the worker count. The [device
summary](verification.md#browser) lists the first pass and Improve on each
hour-long demo. Keep the first click separate from repeat clicks.

### Compare decoding settings

Use the same file, hardware, backend and browser. Each line below runs in its own browser. Supply a local UTF-8 file with one entry per line, for example `GitHub | git hub`.

```sh
WORD_SCORES=1 node scripts/benchmark.mjs webgpu web/example-en.opus en 5
DICTIONARY=terms.txt WORD_SCORES=1 node scripts/benchmark.mjs webgpu web/example-en.opus en 5
DICTIONARY=terms.txt WORD_SCORES=1 BEAM=5 node scripts/benchmark.mjs webgpu web/example-en.opus en 5
```

`BEAM` accepts `1` (default), `4` or `5` (the current **Improve** search). `WORD_SCORES=1` requests the same margins as the app. The final summary includes the number of dictionary entries. The SDK reads only the terms supplied in that request. To compare with a warm hour, keep the first long call separate and take the median of the remaining calls. See the [accuracy and review checks](recognition.md#reproduce-the-accuracy-checks) for corpus commands.

### Measure demo WER

Use a single browser, SDK and device. The two public examples and the
[Russian *White Nights* control](../tests/fixtures/white-nights-ru.opus) each
have an independent reference. The control and its [test-only word list](../tests/fixtures/white-nights-ru.wer.json)
are available in a source download without Git history. They do not ship with the website.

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
BROWSER=firefox node tests/demo-wer.mjs --standalone
node tests/boundary-pass.mjs
node tests/boundary-pass.mjs --sdk
CPU=1 node tests/boundary-pass.mjs
node tests/boundary-pass.mjs --loss
```

`DEMO_WER=1` checks the recording and reference hashes and scores the SDK output after timing. It rejects external dictionary files. Each ranked pass builds context from its own audio. To isolate the acoustic decoder, add `ACOUSTIC_ONLY=1`. These separate beam runs omit `previousSegments` and the page's final spelling edits. Use `tests/demo-wer.mjs` for the actual displayed WER. The shorter boundary test checks the clock, progress and manual edits on a real excerpt. With `--loss`, it deliberately loses the WebGPU device during the extra check and verifies that the CPU completes the same recording.

The [page check](../tests/demo-wer.mjs) uses the independent Python corpus scorer on the displayed text. **Improve** uses beam 5, missing-speech protection and selective boundary checks. For a deployment check, compare `git rev-parse HEAD` with [the published revision](https://pfrankov.github.io/tinyasr-gpu/revision.txt). Run `node tests/demo-wer.mjs` locally and `node tests/demo-wer.mjs --public` on the same browser and device. The four JSON lines include the displayed transcript hash, edit count, reference length and actual backend. The test also checks the WER on screen, undo and a manual edit. See the [results](verification.md#one-hour-demo-wer).

The standalone check saves the models, cuts the network connection and reopens the local HTML. The English example must retain both speakers and the change at 28:18 before and after **Improve**. Missing labels alone would leave the WER unchanged.

### Measure first-pass ranking

Build the SDK with `npm run build`. Use the same recording for both decoder
settings. The [ranking study](ranking/first-pass.md) lists the inputs and controls.

```sh
export CHROME_CHANNEL=chrome WORD_SCORES=1 TINYASR_MODELS_DIR="$PWD/.cache"
unset DEMO_WER DICTIONARY
for lang in ru en
do
  file=tests/fixtures/white-nights-ru.opus
  if [ "$lang" = en ]; then file=web/example-en.opus; fi
  CANDIDATE_DIR=target/sdk BEAM=1 node scripts/benchmark.mjs webgpu "$file" "$lang" 3
  CANDIDATE_DIR=target/sdk BEAM=4 node scripts/benchmark.mjs webgpu "$file" "$lang" 3
done
```

Reverse the order in a fresh process for each repeat. For CPU runs use
`cpu` and record `CPU_WORKERS`. Verify the input and output hashes every time.

### Measure the Improve button

Use a hardware WebGPU adapter. Run `npm run build` and start in the project
root. The [file window report](file-windows.md) gives per-pass error counts
and separates model time from click-to-text latency.

```sh
export CHROME_CHANNEL=chrome
node scripts/benchmark-improve.mjs ru 4 > improve-ru.jsonl
node scripts/benchmark-improve.mjs en 4 > improve-en.jsonl
```

Each browser starts with the full one-hour demo. It clicks **Improve**, then **Undo improvement** and **Improve** again. Group `repeat: false` and `repeat: true` separately. Compare `improved.computeMs` for model work, `improved.totalMs` for the complete speech request and `actionMs` for the interval from the button click to the first animation frame after the new text is in the document. The first transcription, model download and speaker analysis finish before that click. The speed display uses only model work.

The `score` object counts errors in the visible first and improved transcripts. Divide each count by `referenceWords` for WER. To test a recording as a regular upload, pass the audio and its reference as the last two arguments. The reference stays in Node and is used outside the timed interval. Prepare [Russian FLEURS](optimization/reproduce.md) first. Use a fresh directory for each joined WAV.

```sh
trial="$(mktemp -d)"
node scripts/benchmark-improve.mjs ru 1 tests/fixtures/white-nights-ru.opus tests/fixtures/white-nights-ru.wer.json
for split in dev test
do
  data=".cache/fleurs-$split"
  native/.venv/bin/python scripts/benchmark-boundaries.py "$data/references.tsv" join "$data/audio" "$trial/$split.wav"
  node scripts/benchmark-improve.mjs ru 1 "$trial/$split.wav" "$data/references.tsv"
done
```

The joined controls are one recording each. Their pause placement, recording dictionary and WER can differ from the separate-clip scores.

The optional [feature extractor experiment](../scripts/benchmark-improve-audio.mjs)
needs two distinct experimental configurations. Set `BASELINE_DIR` to the
control directory and `CANDIDATE_DIR` to the variant. Both receive the same
PCM, without loading the speech model.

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

The page benchmark includes the UI and preservation of manual edits. The
batch runner measures the SDK on the same inputs without rendering.

Use the following commands to evaluate the dictionary, phrase context, frequency model and combinations on the same acoustic paths. The capture contains beam 5 readings, transcripts and word timings. Use test recordings and keep these files local. Each replay starts with empty recording memory. See [the ranking report](ranking/) and the [decoder settings](improve/).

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
  WORD_SCORES=1 BEAM=1 node scripts/benchmark-batches.mjs "$dir" 1 en --acoustic > "$dir/acoustic.jsonl"
  WORD_SCORES=1 BEAM=1 node scripts/benchmark-batches.mjs "$dir" 1 en > "$dir/first.jsonl"
  WORD_SCORES=1 BEAM=4 node scripts/benchmark-batches.mjs "$dir" 1 en > "$dir/beam4.jsonl"
  node scripts/benchmark-batches.mjs "$dir" 1 en --improve > "$dir/improved.jsonl"
  for pass in acoustic first beam4 improved
  do
    native/.venv/bin/tinyasr-ru score "$dir/references.tsv" "$dir/$pass.jsonl"
  done
done
```

Each chapter supplies its own context, including across utterance boundaries.
The acoustic-only option isolates greedy decoding without first-pass ranking.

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

For short inputs, compare each final transcript with the file run on the same PCM.
Use [the timing study](verification.md#word-latency) for the scope of the measurements.

Use `--long` to exercise confirmed 20-second windows. Each sequence repeats
three times in a single take, giving 40.2 s of Russian and 48 s of English.
Keep word timing separate from hardware counter collection.

```sh
export CHROME_CHANNEL=chrome
for backend in webgpu cpu; do
  node scripts/benchmark-live-words.mjs "$backend" 3 --long > "long-$backend.jsonl"
  node scripts/benchmark-live-words.mjs "$backend" 3 --long --load > "work-$backend.jsonl"
done
```

The runner checks the final text, every cue, margins and speaker turns against
an upload of the recorded WAV. Match each run by backend, input hash and language.
The [live report](file-windows.md#live-speech) pools matched positions across
both languages for each device and backend. Keep the machine free of other
benchmarks during the test.

- The 13.4 s Russian input combines the [FLEURS fixture](../tests/fixtures/ru.wav) and the first eight seconds of the [Russian White Nights recording](../tests/fixtures/white-nights-ru.opus). The 16 s English input combines eight seconds from the English example at 0 and 1,820 s. Both recordings change speakers.
- The script lists approximate word endings in milliseconds, marked by listening to the clips and inspecting the waveform. It aligns visible words in order, ignoring case and punctuation. Consecutive words can blend together, so the results describe these clips and have no sample-level precision.
- `firstMs` measures the delay from the marked end to the first frame in which the correct word reaches 50% opacity. `stableMs` starts at the same boundary and ends when the word stays correct through the final result. Early predictions count as zero delay. Scores cover words shared by the reference and final transcript. A word seen only at completion uses the completion time.
- Pool individual word delays for the median and 90th percentile. Divide the sum of `singles` by the sum of `updates` to measure how often the draft gains exactly one word. This counts text changes before the fade. Revisions that keep or reduce the word count are excluded.
- `computeMs` includes provisional ASR passes. `stopMs` measures time from end of input to the final speech and speaker results. Check `maxInputLatenessMs` for delays feeding the audio. Each run compares all segments, word scores, timing and speaker turns against a separate WAV transcription. `input` and `output` contain SHA-256 digests of the PCM and result.

<a id="live-load"></a>
### CPU and GPU work during recording

Use the same prerequisites as for [word latency](#word-latency). Run the
[workload check](verification.md#live-efficiency) in a separate browser session
so collecting hardware counters does not affect the word timing run.

```sh
export CHROME_CHANNEL=chrome
node scripts/benchmark-live-words.mjs webgpu 3 --load > load-webgpu.jsonl
node scripts/benchmark-live-words.mjs cpu 3 --load > load-cpu.jsonl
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
| `background` | 32 s of English speech with previewEnabled set to false. |

If another workload interrupts a comparison, exclude the affected measurement and repeat it. Set `LIVE_CASE` to `speech-ru`, `speech-en`, `room`, `pauses`, `background` or `meeting` and `LIVE_PAIR` to the original pair number. For example, `LIVE_CASE=pauses LIVE_PAIR=2 node scripts/benchmark-live-words.mjs webgpu 3 --load` runs the second pair in reverse order, with both warm-ups.

For each backend, match the recording and input digest and check the transcript
digest across repeats. Sum CPU and GPU work separately over the load runs.
Use the actual measurement interval as the denominator for utilization.

- `cpuMs` sums the change in CPU time across processes in the isolated Chrome instance, including the renderer, browser, utility processes and GPU process. Multiple threads can run at once. This includes the overhead of the timing hooks in profiled runs.
- WebGPU needs the adapter's `timestamp-query` feature. `gpuMs` sums the measured durations of compute passes on the speech and speaker devices. `devices` gives each worker's breakdown, including passes rounded to zero. `groups` counts dispatched workgroups. Workgroups vary in cost, and passes can overlap. Neither metric covers graphics rendering or data transfers.
- `drafts` counts speech previews. `voiceUpdates` counts analyzed batches, including complete observations. A faster model may fit more previews into a second. Keep the timing and output checks alongside the resource numbers. These counters cannot tell you the temperature or power draw of the laptop.

To compare two encoder schedules, set `BASELINE_DIR` and `CANDIDATE_DIR`
to their respective builds and run `node scripts/benchmark-live-encoder.mjs ru 10`.
The [fixed schedule](../scripts/benchmark-live-encoder.mjs) removes timing-dependent
preview choices from the workload.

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

Use a fresh browser profile. Open the Network panel, preserve the log and select the recording language. Opening the picker or dragging a file onto the page starts speech and the selected word table together. Once the reader accepts the file, both speaker downloads can start. The microphone starts all transcription downloads after permission is granted. **Download now** saves the same set for offline use.

The first two size columns are cumulative. Search is a separate optional download. Sizes use decimal MB and the pinned files, including the compressed speech archive. HTTP content encoding can further reduce network traffic.

| Language | Picker or drag | Transcription with speakers | Optional search |
| --- | ---: | ---: | ---: |
| English | 33.73 MB | 63.56 MB | 8.40 MB |
| Russian | 34.38 MB | 64.22 MB | 11.88 MB |
| Ukrainian | 34.06 MB | 63.89 MB | 15.27 MB |
| German | 32.93 MB | 62.76 MB | 15.27 MB |
| French | 32.60 MB | 62.43 MB | 15.27 MB |
| Amharic | 36.73 MB | 66.56 MB | — |

English, Russian and Ukrainian share a 33.40 MB speech model. Only the word table varies by language. The first pass and Improve use the same files. All languages share 29.83 MB of speaker models.

Opening the page, switching languages and hovering over a sample fetch no models. The browser can establish anonymous connections early. Count a redirect and its final response as one model download. The first eligible query starts both search files if needed. Focusing the field alone can prepare saved files. Offline and Data Saver sessions skip automatic search downloads. To prepare search explicitly, use **Save search model for offline use** under **Models and sample audio**.

When a speaker download competes with speech, the app briefly slows its reads. It measures speech throughput from the start of that overlap. Browsers can still buffer some speaker data, so the first comparison waits for a quarter of the speech package or half the remaining bytes, whichever comes first. The app lifts the preference if throughput fails to improve by 25%, speech stalls for 900 ms or the total wait reaches 12 seconds.

The [browser check](../tests/preload.mjs) holds each response to verify request timing. It releases speech and ranking first and checks the transcript while speakers are pending. Prepare the [local speech archive](#use-local-weights) and run the following commands.

```sh
npm run standalone
node tests/preload.mjs --no-models
node scripts/cache-speakers.mjs --with-search
TINYASR_MODELS_DIR=.cache node tests/preload.mjs
TINYASR_MODELS_DIR=.cache node tests/preload.mjs --standalone
TINYASR_MODELS_DIR=.cache node tests/search-recovery.mjs
TINYASR_MODELS_DIR=.cache CHROME_CHANNEL=chrome node tests/speaker-buffer.mjs
TINYASR_MODELS_DIR=.cache CHROME_CHANNEL=chrome node tests/speaker-buffer.mjs --standalone
```

The first check intercepts all model URLs and requires no saved weights. For a real connection check, inspect the timing of each response in a fresh profile. DNS and TLS may finish before the gesture. A browser can also defer the connection until it receives a request. Keep network timings separate from speech model speed.

The buffer check runs the English hour twice. It sets the browser memory hint to 4 GB and holds both speaker responses until the text can be saved. Use a WebGPU device that can finish the text before the 15-second download timeout. You can also pass paths to MP4 or MOV files with multiple speakers and over 18 minutes of audio.

## Word review and learning

The [word review benchmark](../scripts/benchmark-review.mjs) loads the Russian and English *White Nights* files as ordinary uploads in Chrome with WebGPU. It checks that the transcript, timestamps and speaker labels stay identical across passes and that the review count matches the actual underlines. Use the [local speech archive](#use-local-weights) to avoid downloading the same weights on each run.

```sh
npm run build
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
node scripts/cache-speakers.mjs --with-search
node scripts/benchmark-review.mjs 5 > word-review.csv
```

Run each language in a fresh profile. Keep warm-up separate from measured
calls and compare the saved transcript hashes before aggregating results.

`model_ms` contains only ASR computation. `word_review_ms` times the final spelling check, local learning and any immediate text update. The two times from file selection end at the reviewed text (`text_ready_ms`) and the complete document with speaker labels (`app_ready_ms`). The script records counts and a digest, leaving the actual words out of the CSV. See [review precision and recall](recognition.md#word-review-results) for the separate comparison with human references.

### On-demand spelling choices

Use the [Russian FLEURS corpus](#corpora-and-accuracy) and a standard beam-1 run with word scores. Run from the repository root with the Chrome and model paths above. Replace `test` with `dev` throughout for the development split.

```sh
BEAM=1 WORD_SCORES=1 node scripts/benchmark-batches.mjs .cache/test 1 ru > .cache/beam-1.jsonl
node scripts/benchmark-choices.mjs .cache/test .cache/beam-1.jsonl
```

The [choice benchmark](../scripts/benchmark-choices.mjs) reopens each selected WAV with the built SDK. It measures one word at a time and verifies the original first-pass spelling and score. `first` and `any` count reference matches at rank one and anywhere in the list. [Results and selection criteria](recognition.md#how-often-was-the-right-spelling-offered) explain which errors qualify.

## Measuring file startup

The [file startup benchmark](../scripts/benchmark-startup.mjs) uses the one-hour samples [An Ordinary Story](../web/example.opus) and [White Nights](../web/example-en.opus). The [measurements](startup.md) include model transfer, decoding, speech recognition and automatic speaker labels. The in-app multiplier measures speech computation only.

Prepare the [local speech archive](#use-local-weights). These commands
exercise both empty and saved model caches in the same browser profile.

```sh
npm ci
npm run build
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
node scripts/cache-speakers.mjs --with-search
unset BASELINE_DIR CANDIDATE_DIR
node scripts/benchmark-startup.mjs ru 2500 100 3 > picker.jsonl
node scripts/benchmark-startup.mjs ru 0 100 3 > drop.jsonl
node scripts/benchmark-startup.mjs en 2500 100 3 > english.jsonl
node scripts/benchmark-startup.mjs en 0 100 3 > english-drop.jsonl
node scripts/benchmark-startup.mjs ru 2500 40 3 > slower.jsonl
node scripts/benchmark-startup.mjs en 2500 1000 2 > gigabit.jsonl
```

The arguments select the recording language, picker delay in milliseconds (zero drops immediately), shared throughput in Mbit/s and number of pairs. Set `CANDIDATE_DIR` to use another build in place of `dist`. For a paired run, set `BASELINE_DIR` to the matching control build. Use the same compiler, language settings and pause detector on both sides. On Windows set the directories using PowerShell environment variables and run the same Node commands.

Each run uses a fresh context, then a second page with the saved weights.
Check the digests, request counts, speaker assignments and search hit before
summarizing the timings.

Each JSON line records one run. Compare medians by browser, language, rate, gesture and cache state. `selectionMs` measures the time spent picking the file. `firstMs`, `textMs` and `readyMs` start at selection and end at the first paragraph, all text and final speaker result respectively. `wallMs` includes selection. `literalMs` measures the first visible exact hit. `searchMs` includes the semantic lookup and layout for that same query. A second query checks a known paraphrase. `plannedBeforeFile` and `plannedBeforeQuery` count bytes requested by file selection and the first search, respectively. `plannedAfterQuery` counts the extra bytes requested by the first search. All three count the full size of each requested file, even when the transfer is still in progress.

## Transcript search

Build the browser app and run the [search test](../tests/search.mjs) on both one-hour samples. The test uses the same input handler and worker as the app. It opens a short Russian upload first to exercise reuse of a running speech worker. The demo and the upload use the same word table. Neither downloads search files until the first eligible query.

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

Use identical input bytes and record both backend names. If measuring ASR
and speaker work at the same time, use the full call duration as the wall clock.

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

Use the Russian *White Nights* test fixture to reproduce the published measurements. Prepare a mono PCM16 WAV at 16 kHz once. File conversion and model setup stay outside inference timing. Use the same WAV on every host.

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

On NVIDIA, use `--device cuda` without an Apple profile. For a one-hour resident CUDA series, use `--repeat 3 --preload-pcm --strict`. For the standard hybrid on Apple Silicon, use `--device metal-ane` with no profile. For the file counterpart of a resident test, omit `--preload-pcm` and change the output directory.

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

To check live Russian recognition against independent references, run

```sh
asr=native/.venv/bin/tinyasr-ru
"$asr" corpus fleurs-dev .cache/live-dev
node scripts/corpus.mjs webgpu .cache/live-dev/audio --live > .cache/live.jsonl
"$asr" score .cache/live-dev/references.tsv .cache/live.jsonl
```

Check that every `partialCount` is positive. For each filename the same `segmentSha256` means the complete segment JSON matched, including text, token offsets, word timing and score margins. Compare within a backend because the segment also records the backend name.

For Balalaika, use the original WAV set. Its reference transcripts are machine-generated. Use FLEURS to measure word error rate against human references.

```sh
"$asr" corpus balalaika-wav .cache/balalaika
node scripts/benchmark-batches.mjs .cache/balalaika 3 ru > .cache/batch-bal.jsonl
```

The pinned WAV set has `inputSha256` equal to `523b1ba8e1ed83b1db5350442d06df995e976091dc201b37016a442e282b7714`. A different set of files is a separate experiment.


## Recalculate the results

Use the primary source for the measurement you need. The [CUDA model timer](cuda-compute.json)
starts with acoustic features in memory. The [streaming CLI](optimization/cuda-hour.csv)
accepts the same audio in 20 ms packets. The [native model comparison](demo-native.csv)
uses the two demo hours, with a fresh transcript state and PCM in memory.
Use [the two WhisperServer profiles](demo-native.md#time-tinyasr-alone) to measure a full file. The separate `model_ms` column covers the CUDA encoder and decoder only.
The [browser report](file-windows/clicks.csv) also records how long the interface
takes to show the result.

```sh
python3 - <<'PY'
import csv
import json
from pathlib import Path
from statistics import median

docs = Path("docs")
model = json.loads((docs / "cuda-compute.json").read_text())
print("Encoder and decoder", model["card"], len(model["compute_s"]), "runs")
for name, seconds in [("Best", min(model["compute_s"])), ("Median", median(model["compute_s"]))]:
    print(name, f"{seconds:.6f} s", f"{model['duration_s']/seconds:,.0f}×")
with (docs / "optimization/cuda-hour.csv").open() as f:
    replay = list(csv.DictReader(f))
print("Streaming", median(float(r["sec"]) for r in replay), "s")
with (docs / "demo-native.csv").open() as f:
    rows = list(csv.DictReader(f))
assert {row["backend"] for row in rows} == {"cuda"}
assert {row["gpu"] for row in rows} == {model["card"]}
for lang in ["ru", "en"]:
    group = [r for r in rows if r["language"] == lang and r["warmup"] == "false"]
    assert len({r["pcm_sha256"] for r in group}) == 1
    for name in ["tinyasr-fast", "tinyasr", "parakeet", "gigaam", "whisper-turbo"]:
        samples = [r for r in group if r["model"] == name]
        assert len(samples) == 3 and len({r["transcript_sha256"] for r in samples}) == 1
        seconds = median(float(r["ms"]) for r in samples) / 1000
        print(lang, name, f"{seconds:.3f} s", f"{3600/seconds:,.0f}×", samples[0]["wer"] + "% WER")
PY
```

Check [Whisper large-v3 repetitions](demo-native.md#full-whisper-large-v3-control)
separately. A fast run with unusable output does not belong in the ranking.
For the [native M4 Pro study](verification.md#reproduce-russian-fleurs), sum the
substitutions, insertions and deletions over the 775 independent utterances
and divide by the number of reference words.
