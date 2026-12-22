# Benchmark results and verification

[How to run the benchmarks](benchmarks.md) · [App and SDK checks](scenarios.md) · [Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/)

| Question | Report | Measurements |
| --- | --- | --- |
| How fast is the encoder and decoder on RTX 4090? | [Model computation](#model-only) | [Seven synchronized runs](cuda-compute.json) |
| How long does transcription take on the same GPU? | [Native CUDA model comparison](demo-native.md) | [PCM to text](demo-native.csv) |
| How accurate are the models on short Russian clips? | [Native Metal on M4 Pro](#russian-asr-comparison) | [FLEURS](russian-wer.csv) |
| What does the app show? | [Browser WER](#one-hour-demo-wer) · [WebGPU on two devices](#browser-sdk-on-one-hour-recordings) | [First pass and Improve](file-windows/clicks.csv) |
| How do pauses and repeated words affect accuracy? | [218 recordings](file-windows.md) | [Counts and joins](file-windows/recordings.csv) |
| How long do the first paragraph and speaker labels take? | [Browser startup](startup.md) · [WebGPU and CPU](web-performance.md) | [Click timings](startup-runs.csv) · [SDK](web-runs.csv) |
| How well does diarization work? | [Speaker analysis and meetings](diarization.md) | [Timing](diarization-runs.csv) · [DER](diarization-quality.csv) |
| When does a spoken word appear? | [Microphone](#microphone-recording) · [CUDA streams](optimization/) | [Word times and work](file-windows/microphone.csv) |
| What else was verified? | [Long files](#long-files) · [Search](#transcript-search) · [Languages](#languages) | [Limits](#limits) · [Run the checks](#repeat) |

### Test machines

- **MacBook Pro** with Apple M4 Pro, 12 CPU cores, 16 GPU cores, 24 GB of unified memory and macOS 27.2.1. The native FLEURS comparison used Metal. Browser runs report their own backend.
- **Windows with RTX 4090** on an Intel Core i7-11700KF with 32 GB of RAM, Windows 11 Pro build 22631 and NVIDIA driver 581.29. All native model comparisons on the two demo files used Windows CUDA. The separate Python CUDA package ran in WSL2.

The native model comparison, live browser results and model-only timings each have a different clock. The multiplier is the duration of the recording divided by measured time. We compute it before rounding the time.

## One-hour demo WER

The browser scores only the text it displays. Each demo starts with an empty temporary dictionary. The recognizer learns from the recording and ranks words using earlier phrases. A separate worker uses the reference only to score the finished text. Editing a word updates the browser score. Click **WER** to open the fixed [native CUDA measurements](demo-native.md) above the transcript. They do not change when you edit the text or switch devices.

| Recording | Reference words | First pass | Improve |
| --- | ---: | ---: | ---: |
| [Russian · Обыкновенная история](../web/example.opus) | 7,603 | 356 · 4.68% | 318 · 4.18% |
| [English · White Nights](../web/example-en.opus) | 9,315 | 432 · 4.64% | 381 · 4.09% |

The [browser regression](../tests/demo-wer.mjs) checks these counts against the visible words and verifies that a copy of each demo uploaded as an ordinary file produces the same text in a clean profile. The numeric WER matches the native TinyASR result on both improved demos. Matching counts alone do not guarantee identical punctuation or word times.

### Beam widths for Improve

Improve uses up to five candidate paths, early pruning and a greedy recheck at selected boundaries. The [beam-width study](improve/beam-widths.csv) varies the search settings on the same six uploads. Each setting has three measurements per device and file. The public app exposes a single Improve action. See [decoding and ranking](recognition.md#improve-a-recording) and [the benchmark commands](benchmarks.md#measure-the-improve-button).

## Russian ASR comparison

All four recognizers used **native Metal on the same Apple M4 Pro**. Every audio sample was matched against its stored SHA-256. All 775 Russian FLEURS test clips were recognized separately with no prompts, vocabulary hints or history from other clips. The [results](russian-wer.csv) use the same 15,105 reference words. This is a quality study. It does not compare throughput.

| Engine and model | Substitutions | Deletions | Insertions | Edits | WER |
| --- | ---: | ---: | ---: | ---: | ---: |
| whisper.cpp · Whisper large-v3-turbo | 557 | 91 | 50 | 698 | 4.62% |
| WhisperServer · TinyASR | 671 | 88 | 73 | 832 | 5.51% |
| parakeet.cpp · Parakeet TDT v3 | 770 | 118 | 52 | 940 | 6.22% |
| whisper.cpp · Whisper tiny | 4,395 | 454 | 851 | 5,700 | 37.74% |

The [scorer](../scripts/demo-native/fleurs.py) normalizes case and punctuation, folds Russian ё to е and retains digits. A numeral and its spelled-out form can count as different words. For TinyASR, 294 edits occurred in 155 clips containing digits (8.77% WER) and 538 in the 620 other clips (4.58%). This split describes the references. It does not attribute every error to a numeral.

[WhisperServer’s native file engine](https://github.com/pfrankov/whisper-server/tree/70b20f6258dcf8d0e791f8d534a12c2e799fcb87/ThirdParty/TinyASRGPU) ran TinyASR with device `metal` and the full quality review. The stored control transcripts came from [Parakeet TDT v3](https://huggingface.co/ggml-org/parakeet-GGUF/tree/35156454d1a39de06863303dd209fd2bed6ee079) Q4_0 and [Whisper](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1) large-v3-turbo Q5_0 and tiny Q5_1 in the [pinned ggml implementations](https://github.com/ggml-org/whisper.cpp/tree/1da4dc82fa7996d4edda05890dca65aeceaafd6d). Both ggml decoders were greedy. Whisper used Russian, one candidate and temperature zero. We verified the Metal device logs, file order, individual PCM hashes and sample counts, then scored the saved text again. No browser or CPU-only measurements enter this table.

### Reproduce Russian FLEURS

Start at the repository root on an M4 Pro. Supply the [pinned audio archive and TSV](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/ru_ru) as `test.tar.gz` and `test.tsv`. The [input manifest](optimization/inputs.csv) pins both downloads and the decoded audio in filename order. Use Python 3.12 with `numpy`, `soundfile` and `rapidfuzz`. The adapter accepts float32 WAV directly.

```sh
mkdir -p target
git clone --no-checkout https://github.com/pfrankov/whisper-server.git target/ws-metal
git -C target/ws-metal checkout --detach 70b20f6258dcf8d0e791f8d534a12c2e799fcb87
python3 target/ws-metal/scripts/prepare_rust.py
crate=target/ws-metal/ThirdParty/TinyASRGPU
cp scripts/demo-native/whisperserver.rs "$crate/examples/"
cargo build --locked --release --manifest-path "$crate/Cargo.toml" \
  --example whisperserver --target-dir target/metal
cargo run --release --locked --features cli --bin tinyasr -- --lang ru --fetch

script=scripts/demo-native/fleurs.py
python3 "$script" prepare test.tar.gz test.tsv target/fleurs-ru
python3 "$script" run target/metal/release/examples/whisperserver \
  .cache/en-ru-uk.tzf target/fleurs-ru target/metal.jsonl
python3 "$script" score tinyasr test.tsv target/fleurs-ru target/metal.jsonl
```

The three saved ggml runs are [pinned by checkpoint and capture](../scripts/demo-native/metal-controls.json).
Their weights come from the recorded model manifest. To audit one of these
captures, use `score whisper-turbo`, `score whisper-tiny` or `score parakeet`
with its JSONL and a matching `.log` file. Each line needs the original `file`,
`frames`, `pcm` (SHA-256 of little-endian float samples) and `text`. The scorer
checks the model filename, Metal engine and device in the log. It also
verifies the hash of all four fields in order before scoring. The controls
are pinned to these exact outputs to prevent relabeling a different model.
The CSV records each weight digest and a separate digest of normalized text.

<a id="browser"></a>
## Browser SDK on one-hour recordings

The app displays active computation on the user's own device. The two tables below use the first click on Improve in each session. Numbers are medians of three Chrome WebGPU runs. The full click time includes displaying the revised text. See [measurements, memory and methodology](file-windows.md#timing).

<a id="browser-macbook"></a>
### MacBook Pro M4 Pro

| Language | First pass | First speed | Improve | Improve speed | Click to text |
| --- | ---: | ---: | ---: | ---: | ---: |
| Russian | 4.129 s | 872× | 6.789 s | 530× | 7.304 s |
| English | 3.998 s | 900× | 6.062 s | 594× | 6.598 s |

<a id="browser-windows"></a>
### Windows with RTX 4090

| Language | First pass | First speed | Improve | Improve speed | Click to text |
| --- | ---: | ---: | ---: | ---: | ---: |
| Russian | 1.026 s | 3,508× | 2.247 s | 1,602× | 3.659 s |
| English | 0.969 s | 3,716× | 1.965 s | 1,832× | 3.436 s |

<a id="model-only"></a>
## Native runs on the one-hour sample

<a id="native-cuda"></a>
### RTX 4090 · CUDA in WSL2

Two native CUDA tests used the **same** Russian *White Nights* PCM16 WAV, the same weights and 57,600,000 mono samples at 16 kHz. The [file digest](cuda-compute.json) matches the [streaming environment](optimization/cuda-environment.json). This is a separate recording from the Russian browser demo.

| What the clock covers | Repeats | Best | Median | Speed at median |
| --- | ---: | ---: | ---: | ---: |
| [Encoder and decoder on prepared features](cuda-compute.json) | 7 | **0.14994 s · 24,010×** | 0.15583 s | **23,103×** |
| [Streaming CLI including audio reads, updates and JSONL](optimization/cuda-hour.csv) | 3 | 36.37535 s · 99× | 37.02035 s | 97× |

The [model-only runner](benchmarks.md#model-only) prepares features once and batches independent segments. The FP16 configuration allows 48 encoder inputs per batch and 256 decoder tracks per group. Every timed pass reproduced the reference text of all 276 segments. This checks reproducibility. WER requires a human transcript.

Streaming advances a single state in order. It reads 20 ms packets, advances the model every 320 ms, and emits text along the way. The CLI processed 11,252 updates per hour. That work has different dependencies from an offline batch. The time gap cannot be attributed to CUDA versus WebGPU.

For a complete file, use the [Windows CUDA comparison](demo-native.md). It starts with audio in memory, includes feature extraction and applies full quality review on the two demo files. It does not reuse acoustic features across recordings.

## Microphone recording

<a id="word-latency"></a>
<a id="live-efficiency"></a>
### Word latency and workload

The [live speech table](file-windows.md#live-speech) covers 531 matched positions per device and backend, including CPU-only browsers. The [trace](file-windows/microphone.csv) separates the timing runs from the CPU and GPU counters. Drafts may change. Stop time includes confirmation of the last words. [Reproduce the latency checks](benchmarks.md#word-latency) · [Recording and microphone scenarios](live-transcript.ru.md)

## Transcript search

[Search measurements](web-performance.md#unified-search) distinguish an initial query with saved weights from subsequent searches. The browser combines literal and semantic hits. Search runs locally and transcript text stays on the device.

<a id="long-files"></a>
## Long files and export

- `node tests/motion.mjs` checks the opening lights, reduced motion and a stalled speech model download. The download lights stop when the speaker model starts, even with the speech request still pending. During unattended recognition the page requests no animation frames, makes no canvas image writes and runs no looping CSS animation. Returning through the logo releases the player URL and the workers.
- `node tests/drop.mjs` covers a replacement during download, a drop over search, a stalled format probe, three drops in one event loop turn, rollback after a damaged file, idle worker shutdown and offline reuse. We ran it in Chrome 159, Playwright WebKit 27.2 and Firefox 162 on macOS.
- In Chrome's compositor, the two animated layers behind the download count disappeared when either model started first and when we returned home mid-download. The finished, paused player had no layers with active animations. These checks confirm the animation lifecycle. They do not measure physical GPU memory usage.
- `node tests/processing.mjs` checks the visible stage, percentage, time range and speed while deliberately delaying the model and audio reads. Only stage changes enter the live region.
- `node --test tests/waveform.test.mjs` counts accesses to waveform data for a simulated five-hour stream without a known duration. `node tests/streaming.mjs` compares each early waveform with its later transcript segment on CPU and automatic backends.
- `node tests/speaker-web.mjs` checks speaker counts, editing, mobile controls, playback and exports. In the English sample, selecting the second reader seeks to `28:18` and keeps **Speaker 2** highlighted after the media element reports its final position. The UI matches cues on the 16 kHz sample clock to account for browser rounding.
- `make test-video` checks MP4 and QuickTime MOV in the app, the standalone file and the SDK. The generated files cover H.264, HEVC, AAC-LC, Apple Lossless, PCM24, MP4 fragments with explicit and implicit offsets, a fragment timestamp gap, a delayed sound track and two audio tracks. It checks the waveform clock, muted native playback, search, copy, TXT, speaker analysis, unsupported sound and a video with no audio. See [the test](../tests/video.mjs).
- `node tests/streaming.mjs` holds a 135-second WAV after 1 MiB until both ASR and voice models produce a result. The reader consumed exactly 4,320,044 bytes in reads of at most 512 KiB in Chrome on macOS and Windows and in Playwright WebKit and Firefox on macOS. A separate test holds the speaker weights until ASR has completed a 351-second WAV.
- The [64-bit chunk tests](../tests/movie.test.mjs) cover offsets above 4 GiB, backwards physical seeks, truncated headers and overlapping ranges. In Chrome 159 on the M4 Pro, a one-hour MP4 with a sparse gap (4,535,517,684 logical bytes) and a second, fully populated H.264 video (4,641,252,315 bytes, 10.24 Mb/s video) produced the same text, word timing and speaker hashes as the 240 MB MP4 with identical AAC packets. Two warm SDK calls on the full file in the initial and repeat series took 5.876 s and 9.202 s, with the first words at 127 ms and 171 ms respectively. This local-file run could benefit from the OS disk cache.
- The English sample shows 243 timestamped lines, including the change at 28:18 inside one of 242 ASR paragraphs. The Russian sample has 240 paragraphs, all unlabelled.

<a id="languages"></a>
## Language coverage

With the 20-second first pass, Chrome 159 on a MacBook Pro M4 Pro produced the same initial and improved text on CPU and WebGPU for all 94 language codes. A separate Chrome run on Windows with an RTX 4090 checked the batched decoder against sequential WASM on the same GPU projection. All 94 passed the text, frame and confidence checks. The GPU queue held one submission at a time with up to eight beam dispatches. [Samples, checksums and results](file-windows/language-samples.csv) · [Additional sources](file-windows/extra-audio.csv)

These checks used 74 distinct recordings. Some dialects and alternative writing systems used the same speech. Matching the two decoders checks compatibility. The [word error study](file-windows.md) covers Russian, English and Ukrainian.


<a id="limits"></a>
## Verification scope and limits

- Tests cover browser locale, system and manual themes, drag and drop, replacement uploads, seek, keyboard navigation, an independently scrolling reader, and exports. [Expected behavior](scenarios.md)
- The browser's automatic device choice depends on the browser, driver, power settings and available memory. On device loss the tests check the CPU path and transcript integrity. Open the native benchmark separately to inspect the fixed RTX 4090 results.
- [Speaker tests](diarization.md) include multi-person recordings. Audio quality, overlap and room acoustics affect the result. The two public hours are narrated books.
- The Rust CLI has CPU, CUDA, Metal, Vulkan and DirectX paths. We did not verify a physical AMD Radeon adapter. The [native language checks](native-samples.csv) cover short inputs, not representative accuracy on every language.

<a id="repeat"></a>
## Repeat the checks

Follow the [quick start](../README.md#quick-start), then install the test browsers you need. See [running the benchmarks](benchmarks.md) for SDK and native commands, the [model archive](benchmarks.md#use-local-weights) and [corpus instructions](benchmarks.md#corpora-and-accuracy).

```sh
npx playwright install chromium firefox webkit
CHROME_CHANNEL=chrome REQUIRE_WEBGPU=1 make test-web
make test-video test-speakers test-search
PAGE_LANGUAGE=en node tests/long.mjs --example
PAGE_LANGUAGE=en BROWSER=firefox node tests/long.mjs --example
STANDALONE=1 REQUIRE_WEBGPU=1 node tests/long.mjs --example --example meeting.wav meeting.m4a
CHROME_CHANNEL=chrome make test-gpu
```

`tests/long.mjs` reports `latencyMs` from the sample click or file selection to the first paragraph (`firstRow`), seven paragraphs (`sevenRows`), the next-file control (`newFile`) and completion of both models (`finished`). These wall times measure DOM updates, including startup and any waits. They do not enter the model speed. Repeat `--example` in one invocation to compare cold and warm runs.

Use your own files for `meeting.wav` and `meeting.m4a`. For the full catalog, supply one `CODE.wav` per language code in [the catalog](../native/tinyasr_cuda/checkpoint.json) and one directory of pinned `*.tzf.gz` archives. The checks require matching transcripts and backend selection, and reject repeated requests for the same package.

```sh
TINYASR_MODELS_DIR=archives node tests/catalog.mjs samples
TINYASR_MODELS_DIR=archives node tests/gpu-batch.mjs samples
```
