# Benchmark results and verification

[Native CUDA on the two one-hour demos](demo-native.md) · [Russian ASR comparison](#russian-asr-comparison) · [Current one-hour demo scores](#one-hour-demo-wer) · [Compare the beam widths](benchmarks.md#measure-demo-wer)

[First-pass ranking and archived demo WER](ranking/first-pass.md) compares the previous default, first-pass ranking and beam 4 on the MacBook Pro M4 Pro and Windows RTX 4090. It includes full SDK times, separate model times and [all 224 calls](ranking/first-pass-runs.csv).

[Ranking on completed recordings](ranking/) compares the temporary dictionary, neighbouring words and the learned ranker. The [earlier Improve study](improve/) measured quiet speech and missing-phrase protection. Both distinguish model time from the wait for visible text.

[CUDA streaming, slow input and long-recording accuracy](optimization/) includes the 0.3.2 comparison and [reproduction steps](optimization/reproduce.md).

[Personal dictionary, automatic corrections and Improve](recognition.md) covers both browser decoders, Russian word error rates, [review selection on full recordings and human-referenced clips](recognition.md#word-review-results) and the cost of word review on one-hour files.

[Microphone CPU and GPU measurements](#live-efficiency) cover continuous speech, quiet input, pauses and background recording. [Earlier word latency results](#word-latency) describe the introduction of 128 ms previews.

**December 18, 2026** · [File selection to full text, speaker labels and first search](startup.md) · [Browser SDK, time to text, speaker analysis and search](web-performance.md) · [Individual SDK calls](web-runs.csv). The earlier browser tables below document the previous releases. Native results remain separate.

Measurements from December 16–17, 2026 and the separately identified reference runs. See [how to run the benchmarks](benchmarks.md), [individual runs (CSV)](benchmarks.csv), [how to recalculate the tables](benchmarks.md#recalculate-the-results) and [test scenarios](scenarios.md).

| Where the code ran | Reports |
| --- | --- |
| File selection on MacBook Pro M4 Pro and Windows RTX 4090 | [First text, final labels and search with new or saved models](startup.md) · [128 runs](startup-runs.csv) |
| Transcript search on MacBook Pro M4 Pro | [Browser latency and paraphrase checks](#transcript-search) |
| Combined ASR and speaker analysis | [MP4, Opus, first text and full-call timings](diarization.md#combined-processing) · [Per-run CSV](combined-runs.csv) |
| Speaker diarization in the browser | [MacBook Pro, Windows with RTX 4090 and meeting accuracy](diarization.md) · [Raw timings](diarization-runs.csv) · [Per-recording error rates](diarization-quality.csv) |
| Browser on MacBook Pro M4 Pro | [Time to readable text](#time-to-text) · [Chrome and WebKit](#browser-macbook) · [Stage timings](#profile) · [Earlier CPU and GPU builds](#early-mac) |
| Browser on Windows with RTX 4090 | [Chrome, Edge and CPU](#browser-windows) · [Stage timings](#profile) · [Multi-file batches](#browser-corpora) |
| Native on MacBook Pro M4 Pro | [MLX, Metal and Core ML](#native-macbook) · [Rust CLI](#rust-cli) |
| Native on Windows with RTX 4090 | [CUDA in WSL2](#native-cuda) · [DirectX 12 and Vulkan](#rust-cli) |
| Native reference hardware | [RTX 3090 vs RTX 4090](#nvidia) · [20-core M4 Pro](#apple-reference) |
| Validation | [Long files and export](#long-files) · [Language coverage](#languages) · [Accuracy](#accuracy) · [Limits](#limits) · [Reproduction](#repeat) |

**Best** is the fastest measured run in that row. **Median speed** is the audio duration divided by the median time, calculated before rounding. **Combined speed** divides total nonempty audio by total elapsed time. A rate of 1,000× means one second of measured time per 1,000 seconds of audio. Compare rows with the same input and the same timing boundary.

### Test machines

- **MacBook Pro** with Apple M4 Pro, 12 CPU cores, 16 GPU cores, 24 GB unified memory and macOS 27.2.1. Chrome 159.0.8154.59, Playwright WebKit 27.2 and Firefox 162.0. WebKit here is a desktop test engine. We did not test an iPhone or Safari.
- **Windows with RTX 4090** running Windows 11 Pro build 22631, Intel Core i7-11700KF, 32 GB RAM, NVIDIA GeForce RTX 4090 and driver 581.29. Chrome 158.0.8127.36 and Edge 158.0.4370.33 reported a hardware NVIDIA Lovelace WebGPU adapter. CUDA ran in Ubuntu 24.04.5 on WSL2.
- **Reference hardware** includes a Linux RTX 3090 and a separate Apple M4 Pro with 20 GPU cores and 48 GiB. The [archived reports](../native/benchmarks/) describe those machines. Their results are kept separate from the MacBook measurements.

## One-hour demo WER

These scores follow the live text in Instant Voice to Text. The [separate comparison on an RTX 4090](demo-native.md) scores each native implementation's own output. Native TinyASR and the browser now use 20-second drafts, up to 24 seconds on review, beam 5 and selective checks. The normalized words match on both hours. [Before and after, including regressions](demo-native.md#what-changed-in-tinyasr).

December 21, 2026 · Chrome 159.0.8154.110 · WebGPU · [Compare all 218 recordings](file-windows.md) · [Reproduce](benchmarks.md#measure-the-improve-button)

| Recording | Words | Earlier first pass | Current first pass | Earlier Improve | Current Improve |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Russian · Обыкновенная история](../web/example.opus) | 7,603 | 353 · 4.64% | 356 · 4.68% | 317 · 4.17% | **318 · 4.18%** |
| [English · White Nights](../web/example-en.opus) | 9,315 | 415 · 4.46% | 432 · 4.64% | 397 · 4.26% | **381 · 4.09%** |

Both hours lost some first-pass accuracy with the new cuts. Improve left one extra edit in Russian and removed 16 in English. The choice of windows uses the broader evaluation. Neither recording supplies words to the decoder, dictionary or ranker from its reference.

### Earlier boundary checks with 16-second windows

December 20, 2026 · MacBook Pro M4 Pro · Chrome 159.0.8154.110 · WebGPU. [Reproduce these checks](benchmarks.md#measure-demo-wer) · [Recordings and independent references](../NOTICE.md#one-hour-recordings)

The page learns from the recording as it runs, starting with an empty temporary dictionary each time. It ranks alternatives and checks spellings using the same logic as an upload. The book is only used by the separate WER worker.

| Recording | Reference words | First pass | Improve with boundary checks | Previous beam 5 | Earlier beam 4 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Russian · Обыкновенная история](../web/example.opus) | 7,603 | 353 · 4.64% | **317 · 4.17%** | 327 · 4.30% | 334 · 4.39% |
| [English · White Nights](../web/example-en.opus) | 9,315 | 415 · 4.46% | **397 · 4.26%** | 400 · 4.29% | 409 · 4.39% |

The first pass stayed identical. [Improve](recognition.md#checking-words-across-an-audio-cut) still keeps up to five paths with early pruning on both demo models. It rechecked 51 of 274 Russian cuts and 44 of 272 English cuts with the existing model at beam 1. The earlier unranked page had 366 and 341 errors in Russian, and 423 and 413 in English.

Separate **SDK** calls without `previousSegments` returned 353, 339 and 332 errors in Russian and 416, 410 and 401 in English at beam widths one, four and five. The **page** scores the final visible text, including automatic corrections, missing-speech protection and boundary checks. A separate [acoustic-only comparison](#russian-asr-comparison) keeps the original settings. For the archived Russian *White Nights* sample that mode gave 1,652 errors at beam one and 1,615 at beam four on 8,541 words, with 1,563 after missing-speech protection.

We selected the new Russian hour for clarity and low WER after compression. The difference measures how the choice of recording affects this demo. Use the [held-out test sets](ranking/first-pass.md#accuracy) to assess model changes. Earlier timing, ranking and microphone reports used the original Russian *White Nights* wherever they refer to the Russian example.

The [browser test](../tests/demo-wer.mjs) independently scored the visible document on Chrome WebGPU, Chrome CPU and WebKit. Both demos agreed across engines after the first pass, improvement, undo and a manual correction. Reopening a sample after uploading a personal file reproduced the same text. Both passes also matched the same Opus file uploaded in a fresh Chrome profile. Stored terms and language history stayed unchanged during the demo. Uploaded files used the ordinary personalized path, even with the same name as a sample.

On December 21, 2026 we also compared the hosted build with the standalone HTML opened from disk in Playwright WebKit 27.2 on macOS. Previously, WebKit could fail to read a queued audio Blob in a local worker. The English hour kept its 4.46% WER but lost the second reader. Passing PCM arrays directly through the [bounded speaker queue](diarization.md#how-it-works-and-where-it-can-fail) restored all 274 timestamped paragraphs, including the change at 28:18. Text, timestamps and labels matched the hosted build. Both speakers remained after **Improve** with the network disabled.

### Cost of checking boundaries

The [button benchmark](benchmarks.md#measure-the-improve-button) alternated the previous [beam-5 build](https://github.com/pfrankov/tinyasr-gpu/tree/2cb05e9a36bffdfc32e51d72e4fb71f6580a6b93) and the new build on Chrome WebGPU on the M4 Pro. Each cell shows the median in seconds over three pairs, before → after. The first transcription and downloads finished before the click. Model time covers recognition and ranking. Click time ends at the first displayed frame of the revised document. [All 24 measurements](improve/boundaries.csv) include a repeat after undo.

| Hour | First pass model | Improve model | Click to text | Click after undo |
| --- | ---: | ---: | ---: | ---: |
| Russian | 3.87 → 3.87 | 6.78 → 7.31 | 6.88 → 7.51 | 6.81 → 7.52 |
| English | 3.87 → 3.88 | 5.73 → 6.12 | 5.82 → 6.29 | 5.65 → 6.27 |

### Other recordings

We also uploaded the earlier Russian example and two long files made by joining each Russian FLEURS split in filename order, without added silence. The reference stayed outside the page. These results measure one continuous timeline and dictionary per file. The [individual-clip comparison](#russian-asr-comparison) has different boundaries and resets context between clips.

| Upload | Words | First | Previous Improve | With checks | Cuts checked |
| --- | ---: | ---: | ---: | ---: | ---: |
| Russian *White Nights* | 8,541 | 1,633 | 1,539 | 1,534 | 70 / 278 |
| FLEURS dev · 356 clips | 6,501 | 423 | 403 | 389 | 65 / 293 |
| FLEURS test · 775 clips | 15,105 | 974 | 901 | 888 | 96 / 691 |

The two current demos and FLEURS dev informed the selection rule. The last row was checked after choosing the rule and reached the limit of 96 extra windows. The gain on a recording can include regressions on individual words.

### Beam widths for Improve

**Improve keeps one configuration, 5 + 1.** The first number is the beam width for the full second pass. The other applies only to selected boundaries. The two beam-5 trials rechecked the same 422 cuts. Widening the boundary search to two took longer on both devices and added three word errors overall. A width of two for the full pass was faster and cost 80 extra errors.

| Full pass + checks | Errors | WER | M4 Pro model | M4 Pro click to text | RTX 4090 model | RTX 4090 click to text |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 + 1 | 4,958 | 8.044% | 42.37 s | 44.06 s | 11.72 s | 18.84 s |
| **5 + 1** | **4,878** | **7.914%** | 58.48 s | 60.08 s | 22.27 s | 29.59 s |
| 5 + 2 | 4,881 | 7.919% | 60.08 s | 61.78 s | 23.38 s | 35.17 s |

On December 21, 2026 we tested [93b11eb](https://github.com/pfrankov/tinyasr-gpu/commit/93b11eb3bb7f06599df20dfa97fdb7e8a603d9f6) and experimental builds in Chrome 159.0.8154.110 on WebGPU. The [108 timed clicks](improve/beam-widths.csv) cover a MacBook Pro with M4 Pro and a Windows desktop with RTX 4090. Each combination ran three times in fresh profiles, rotating the order. We summed the per-file medians. Both timers exclude model downloads, the initial pass and speaker analysis. Click time includes setup and ends on the first frame with the revised text.

The six uploads total 8 h 21 min 5 s. They include both demo hours, the archived Russian hour, Russian FLEURS dev and test, and English FLEURS test. Each split formed one file. The initial transcripts had 5,265 errors across 61,638 reference words. The page learned words from each recording, ranked candidates and used the previous transcript to protect omitted speech. Scoring ran outside the browser. The final text matched across devices for every setting. Individual files varied. On English FLEURS test, 5 + 2 saved one error. On Russian FLEURS dev, 2 + 1 saved two.

## Russian ASR comparison

December 20, 2026 · Apple M4 Pro · [Results by model](../README.md#russian-word-error-rate) · [All 48 measurements](russian-wer.csv)

All 12 configurations received the same 16 kHz mono audio. We reset context between clips and supplied no external vocabulary or text prompts. TinyASR used [`acousticOnly: true`](recognition.md#demo-word-error-rate) in Chrome 159 with WebGPU. The [first-pass ranking study](ranking/first-pass.md#accuracy) separately measures the effects of ranking on personal files.

- **FLEURS** covers the full [Russian test split](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/ru_ru). We aligned each of the 775 clips independently and divided the total word edits by 15,105 reference words. The clips contain 344 distinct sentences.
- **One-hour demo** uses the [Russian recording](../NOTICE.md#one-hour-recordings) decoded to PCM16. All engines used the same 275 consecutive intervals from TinyASR. We joined their outputs and scored the whole hour against 7,603 reference words. Different segmentation can change the results.

The [scorer](../native/tinyasr_cuda/score.py) applies Unicode NFKC, lowercases text, folds ё into е and splits on punctuation. It preserves digits. On the 155 FLEURS clips with digits in the reference, full-context GigaAM raw scored 18.57% and E2E scored 6.38%. On the other 620 clips, raw scored 2.33% and E2E scored 2.71%. The CSV identifies these groups as `digits` and `no_digits`. Both datasets contain read speech.

### Models and decoding

- [GigaAM v4 RNN-T INT8](https://huggingface.co/istupakov/gigaam-v4-onnx/tree/ca06ac6f19de8e321a12e6a7804fc0975a04d293) used the full context of each clip with onnx-asr 0.13.0 and ONNX Runtime 1.32.0 on CPU. The [streaming export](https://github.com/salute-developers/GigaAM/tree/e9bbf2e773eedd217c6f0d3b89b9728c41332b7d) used FP32, 320 ms of lookahead and ONNX Runtime 1.23.2. Raw emits unformatted words. E2E also predicts casing, punctuation and number formatting.
- [Parakeet TDT v3](https://huggingface.co/ggml-org/parakeet-GGUF/tree/35156454d1a39de06863303dd209fd2bed6ee079) and [Whisper](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1) used [whisper.cpp](https://github.com/ggml-org/whisper.cpp/tree/1da4dc82fa7996d4edda05890dca65aeceaafd6d) on Metal with greedy decoding. Whisper used Russian, temperature zero and one candidate. Parakeet and GigaAM handled language selection internally.
- [Nemotron 3.5 ASR](https://k2-fsa.github.io/sherpa/onnx/nemo/nemotron-streaming.html) used the 560 ms INT8 export with sherpa-onnx 2.0.4 on CPU, Russian and greedy decoding.

Both `ggml-large-v3-turbo-q5_0.bin` files contain 574,041,195 bytes. Their SHA-256 digests start with [`39422170` for ggerganov](https://huggingface.co/ggerganov/whisper.cpp/blob/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin) and [`f3d8dc1f` for WhisperServer 3.1.0](https://github.com/pfrankov/whisper-server/blob/10199e5449aa511fd79adfb1870f13f7652d9d95/CLI/FileModel.swift#L165-L183). With the same decoder settings, the first file produced 698 FLEURS errors and the second produced 1,366. These figures apply to those specific files.

## Upstream TinyASR benchmarks

The TinyASR author reports **120×** real-time speed on an M5 Pro (native CPU, four SIMD threads), **about 60×** in Chrome on the same machine (four threads), and **38.7×** on a Galaxy Z Fold7 (6,233 clips). These runs use the full-context second pass with beam width 4. The upstream report also lists **1,317×** on an RTX PRO 6000 Blackwell using a compiled CUDA build of the shipped `en-ru-uk.tzf` model (INT4 weights converted to BF16, beam width 4).

These are results from the upstream project, not independent replications of TinyASR GPU. The devices, inputs, and decoding settings differ from ours. Do not use these numbers to fill missing cells in the README or to calculate a speedup.

[Upstream README](https://github.com/dkaraush/tinyasr/blob/fcb04d3b46fde69a6f73461a75567f94d613f0f9/README.md) · [Benchmark data](https://github.com/dkaraush/tinyasr/blob/fcb04d3b46fde69a6f73461a75567f94d613f0f9/benchmark.html)

<a id="browser"></a>
## Browser SDK on one-hour recordings

The benchmark imported only `tinyasr.mjs` on an empty page. After a [5.4-second warm-up](../tests/fixtures/ru.wav), each call to `Transcriber.transcribe(file)` processed all 3,600 seconds of the selected recording. Rust 1.100.1 and Node.js 24.16.0 were used for the build. The baseline encoded one window at a time on the GPU and decoded it on the CPU. The new SDK batches both encoding and token search on WebGPU. Both builds used identical weights and recordings.

Chrome and Edge each ran two series of three calls per language and build. The second series reversed the build and language order. The first long call in each series includes kernel selection. WebKit ran three calls per language and build. All times below are in seconds. The gain compares median model times before and after batching. The final column measures the entire warmed SDK call.

<a id="browser-macbook"></a>
### MacBook Pro M4 Pro

| Browser | Audio | Runs | Best | Median speed | Old model | New model | Gain | Full call |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome | English | 6 | 1,094× | 1,093× | 5.216 | 3.292 | 1.58× | 3.549 |
| Chrome | Russian | 6 | 1,042× | 1,039× | 5.441 | 3.464 | 1.57× | 3.710 |
| WebKit | English | 3 | 758× | 755× | 7.508 | 4.766 | 1.58× | 4.877 |
| WebKit | Russian | 3 | 731× | 730× | 7.555 | 4.932 | 1.53× | 5.044 |

<a id="browser-windows"></a>
### Windows with RTX 4090

| Browser | Audio | Runs | Best | Median speed | Old model | New model | Gain | Full call |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome | English | 6 | 6,577× | 6,414× | 6.875 | 0.561 | 12.25× | 1.209 |
| Chrome | Russian | 6 | 6,019× | 5,959× | 9.683 | 0.604 | 16.03× | 1.222 |
| Edge | English | 6 | 6,559× | 6,398× | 6.786 | 0.563 | 12.06× | 1.213 |
| Edge | Russian | 6 | 6,098× | 5,989× | 9.480 | 0.601 | 15.77× | 1.226 |

Chrome returned the first segment after 47 ms for English and 59 ms for Russian. Full calls were 5.72× and 7.96× faster, respectively. A separate check of the example app gave median rates of 6,536× and 6,052× over three warm runs. The on-screen rates matched SDK events on all eight calls, including two first calls.

Chrome on the i7-11700KF used six CPU workers in a separate single-pass check. The English hour took 60.797 s of model time (59×) and the Russian hour took 62.378 s (58×).

Within each browser, text and the JSON containing segment boundaries, word offsets and timestamps had identical SHA-256 hashes before and after batching. Text hashes also matched the CPU results. The Russian recording yielded 277 segments and English yielded 273. Timed JSON includes the backend, and `Intl.Segmenter` may split words differently across browsers. Compare timed hashes within the same environment and backend.

### How the timer works

- `computeMs` measures encoder and decoder calls. In batch mode it times `recognize` from prepared features to tokens and text, including GPU submission, synchronization and readback.
- Worker clocks use a [common time origin](https://www.w3.org/TR/hr-time-3/#examples). Overlapping calls count once. The timer excludes model transfer, verification, setup, file I/O, audio preparation, word alignment and UI rendering.
- During processing the rate is `event.processedSeconds * 1000 / event.computeMs`. A batch shares both counters, while each segment has its own `end`. The final rate uses `result.duration * 1000 / result.computeMs`. The UI rounds only for display and formats numbers using its locale.
- `elapsedMs` measures the worker pipeline after the first window and model are ready. `totalMs` covers the entire SDK call and can include a model download on first use.

The [CPU test](../tests/processing.mjs) delays a weight transfer by 900 ms and a file read by 220 ms. The [GPU test](../tests/gpu-flow.mjs) adds two 350 ms setup delays. The [interval tests](../tests/compute.test.mjs) cover overlapping calls that finish out of order.

<a id="profile"></a>
### Where the browser spends time

A separate Chrome run used worker timings and WebGPU `timestamp-query` at compute pass boundaries. Each mode and language had a full warm-up, then five measured calls on Windows or three on the MacBook. Each column is an independent median in milliseconds. **The columns overlap.** Two workers prepare audio in parallel with each other and the GPU.

| Device | Audio | Full call | Model | Decode and split audio | Features | GPU encoder | GPU token search |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro | English | 4,026 | 3,740 | 759 | 542 | 3,461 | 245 |
| MacBook Pro | Russian | 4,131 | 3,886 | 725 | 529 | 3,461 | 395 |
| Windows RTX 4090 | English | 1,214 | 552 | 1,006 | 831 | 449 | 58 |
| Windows RTX 4090 | Russian | 1,221 | 595 | 991 | 832 | 449 | 86 |

Decoding includes waiting for file reads. Model time includes synchronization, result transfer and CPU token search for the first segment. GPU token search covers the remaining batches.

- **MacBook Pro.** On Russian audio all features were ready by 1,839 ms. The GPU started the final batch at 2,934 ms after finishing the preceding batch. Gaps between model calls totaled 234 ms. The encoder dominated.
- **Windows with RTX 4090.** The first Russian segment arrived in about 60 ms. The first full batch was ready at 380 ms. The final features arrived at 1,048 ms and the last batch took another 172 ms. Gaps between model calls totaled 606 ms, including audio preparation and result delivery. Reading file blocks cost about 12 ms.
- **Linear operations.** Splitting the encoder passes for a separate estimate yielded about 2,599 ms on the MacBook and 296 ms on the RTX 4090. GPU timer granularity and additional pass boundaries limit precision.

In a format control, a Float32 WAV contained the same 57,600,000 decoded Russian samples as the Opus source. Median full calls over four repeats per format were 4,010 ms for Opus and 3,954 ms for WAV on the MacBook, and 1,225 ms and 1,134 ms on Windows. Conversion was excluded. The file grew from 2,432,266 to 230,400,044 bytes, so the app ships Opus.

Without instrumentation, median Russian calls took 4,113 ms on the MacBook and 1,217 ms on Windows. The WASM binary matched the main comparison and all diagnostic modes returned matching timed segment hashes.

<a id="browser-corpora"></a>
### Multi-file WebGPU on Windows with RTX 4090

One pass over 193 Balalaika WAVs, one SDK call per file in Chrome, dropped from 79.738 s to 23.518 s. Summed model time dropped from 69.227 s to 13.694 s (472× to 2,384×). Text and timed segment hashes matched for all 193 files and 2,600 windows.

The [batch runner](../scripts/benchmark-batches.mjs) uses the low-level WASM API to pack up to 96 windows from multiple files, preserving file boundaries. Each corpus had a full warm-up and three timed passes. Medians below exclude audio preparation and JSONL export.

| Corpus | Files | Audio (s) | Model (s) | Median speed | Empty segments |
| --- | ---: | ---: | ---: | ---: | ---: |
| Balalaika WAV | 193 | 32,645.547 | 5.0507 | 6,464× | 0 / 2,600 |
| FLEURS Russian test | 775 | 8,993.82 | 1.4194 | 6,336× | 10 / 861 |
| FLEURS Russian dev | 356 | 3,883.56 | 0.6532 | 5,945× | 6 / 389 |

All 1,324 files produced text matching the per-file controls, including case and punctuation. FLEURS has human references. Balalaika has machine transcripts, so we keep disagreement with those transcripts separate from [human-reference WER](#accuracy).

<a id="model-only"></a>
## Native runs on the one-hour sample

The [model-only runner](benchmarks.md#model-only) used the same Russian PCM16 WAV on the MacBook and the RTX 4090. The input contained 57,600,000 mono samples at 16 kHz. All runs used TinyASR RU 0.3.1 and the same weights. The runner prepares acoustic features once, times the encoder and decoder with synchronization around each group, then compares every segment against an unmodified full pass on the same backend. Each table reports the speed at the median time and the fastest individual run.

<a id="native-macbook"></a>
### MacBook Pro M4 Pro · MLX and Core ML

This MacBook has a 16-core GPU and 24 GB of memory. We used Python 3.12.13, MLX 0.32.5 and Core ML Tools 9.0 on macOS 27.2.1. Each row includes seven timed passes after warm-up.

| Native model | Segments | Best | Best time | Median speed | Median time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Metal + Core ML, `fast`, 9 s | 488 | **5,116×** | 0.704 s | 5,099× | 0.706 s |
| Metal + Core ML, `full-rate`, 16 s | 276 | 2,848× | 1.264 s | 2,823× | 1.275 s |
| Metal + Core ML, standard | 276 | 2,046× | 1.759 s | 2,041× | 1.764 s |
| Metal, standard | 276 | 1,669× | 2.157 s | 1,661× | 2.168 s |

The fast profile changes the frame spacing and may change the text. We tested every integer window limit from 8 through 16 seconds on the same WAV. Only 9 seconds passed the strict check on this recording. At 16 seconds each of five passes returned one empty segment from 57:06.06 to 57:21.20. That configuration is excluded from the best valid results. Nonempty segments alone do not establish word accuracy.

**File and resident PCM throughput.** These are separate [native queue runs](benchmarks.md#file-and-resident-pcm), five measured passes per row after a full warm-up. They include feature extraction and JSONL output. The file path also includes input preparation. All accepted configurations reproduced the corresponding model-only text. System scheduling determines whether the Neural Engine executes an operation.

| Profile | WAV best | WAV median | Resident PCM best | Resident PCM median |
| --- | ---: | ---: | ---: | ---: |
| `fast`, 9 s | 4,864× | 4,845× | 5,009× | 4,957× |
| `full-rate`, 16 s | 2,777× | 2,760× | 2,795× | 2,776× |
| Standard hybrid | 2,008× | 1,999× | 2,035× | 2,027× |
| Standard Metal | 1,706× | 1,700× | 1,793× | 1,784× |

<a id="native-cuda"></a>
### Windows with RTX 4090 · CUDA in WSL2

These FP16 measurements used PyTorch 2.9.1+cu128, Triton 3.5.1 and CUDA 12.8. Batch mode used `batch=48` and `decode=256`. Serial mode used 1 for both. The original two processes and the new runner check are separate series. Both returned the same text hashes for their respective configurations.

| Series | Runs | Best | Best time | Median speed | Median time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Batch, new runner | 7 | **23,352×** | 0.15416 s | 17,622× | 0.20429 s |
| Batch, original two series | 14 | 22,862× | 0.15747 s | 21,979× | 0.16379 s |
| Serial, new runner | 3 | 508× | 7.08253 s | 505× | 7.13170 s |
| Serial, original two series | 6 | 492× | 7.31620 s | 475× | 7.57124 s |

The original batched range was 0.157–0.442 s. Its median was 3.69× faster than Chrome WebGPU on the Russian hour (0.60415 s). CUDA used 276 segments in FP16. The browser used 277 and accumulated in FP32. The transcripts differ. This comparison cannot isolate browser overhead.

The stock CUDA benchmark with preloaded PCM, acoustic features computed every time and JSONL output reached **19,573×** across six calls. On Balalaika, a separate model-only CUDA test took a median of 11.012 s for 195,873.282 s of audio (17,787×), three measurements of six passes each. This was 2.75× the browser batch rate on the same WAV corpus. Input digests matched.

<a id="nvidia"></a>
## Native corpus comparison · RTX 3090 and RTX 4090

These runs follow the [NVIDIA queue protocol](../native/docs/benchmark.md#nvidia-cuda). The [RTX 3090 archive](../native/benchmarks/) used TinyASR 0.1.0 on Linux with a Core i9-11900K. We ran two series on the RTX 4090 under WSL2 with TinyASR 0.3.1 and reversed the test order. We verified identical weights, audio, grouping, PyTorch, Triton and CUDA versions. The machines differ in CPU, host OS, driver and TinyASR version.

Throughput includes feature computation and result writing. WAV mode also includes disk reads, splitting and transfer. Resident mode preloads PCM. The change column compares combined throughput. There is no RTX 3090 measurement of the one-hour book.

| Input | 3090 best | 3090 combined | 4090 best | 4090 combined | Change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Balalaika, resident PCM | **12,534×** | 12,505× | **16,757×** | 15,122× | +20.93% |
| Balalaika, WAV | 12,164× | 12,116× | 16,568× | 14,586× | +20.39% |
| FLEURS test, WAV | 9,658× | 9,658× | 7,798× | 7,529× | −22.04% |
| FLEURS dev, WAV | 9,691× | 9,691× | 7,799× | 6,597× | −31.92% |

For Balalaika each series had three measurements of six corpus passes after warm-up. FLEURS had one measurement per split on the RTX 3090 and two per split on the RTX 4090. Transcripts were stable within a series but differed between cards. Test WER was 6.289% on the RTX 3090 and 6.309% on the RTX 4090. Dev WER was 5.876% and 5.845%. The difference on short clips cannot be attributed solely to the GPU.

<a id="apple-reference"></a>
## Native corpus comparison · archived M4 Pro

The supplied [Apple Silicon reports](../native/docs/apple.md) used a separate **20-core GPU, 48 GiB** M4 Pro on macOS 27.3. The input was the 193-file Balalaika set, 32,645.547 s per pass. Each value below is the fastest complete pass followed by the combined rate across all timed passes. Fast WAV had 11 measured passes. Other rows had three.

| Profile | WAV best | WAV combined | Resident PCM best | Resident PCM combined |
| --- | ---: | ---: | ---: | ---: |
| Metal + Core ML, fast | 5,977× | 5,942× | **6,260×** | 6,248× |
| Metal + Core ML, full-rate | 2,402× | 2,316× | 2,453× | 2,433× |
| Standard hybrid | 2,179× | 2,133× | 1,804× | 1,757× |
| Standard Metal | 2,007× | 1,948× | 1,804× | 1,678× |

Standard results use 0.2.0. Full-rate and fast WAV use 0.3.0. Fast resident PCM uses 0.3.1. In the archived FLEURS test, fast WER was 8.04% and full-rate WER was 6.28%. Those rates apply to the archived profiles, not to the MacBook’s 9-second run. See the [profile comparisons](../native/docs/performance.md) for queue sizes, loading effects and the 1,024-clip experiment that changed 18 of 193 transcripts.

<a id="rust-cli"></a>
## Rust CLI on macOS and Windows

The Rust CLI runs the encoder on the selected GPU and decodes on the CPU one window at a time. CPU mode runs both stages on the CPU. For each language and backend we passed the short warm-up and all measured files to the same process with `--jsonl`. These results use `compute_s` on the original one-hour Opus files. Across the 12 Windows GPU runs, six MacBook GPU runs and two MacBook CPU runs the text matched the browser. We counted 277 Russian and 273 English segments.

| Machine | Backend | Language | Runs | Best | Median speed | Median model time |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Metal | English | 3 | 288× | 287× | 12.529 s |
| MacBook Pro M4 Pro | Metal | Russian | 3 | 261× | 258× | 13.956 s |
| MacBook Pro M4 Pro | CPU | English | 1 | 24× | 24× | 148.336 s |
| MacBook Pro M4 Pro | CPU | Russian | 1 | 24× | 24× | 149.496 s |
| Windows with RTX 4090 | DirectX 12 | English | 3 | 480× | 479× | 7.509 s |
| Windows with RTX 4090 | DirectX 12 | Russian | 3 | 350× | 348× | 10.331 s |
| Windows with RTX 4090 | Vulkan | English | 3 | 450× | 447× | 8.045 s |
| Windows with RTX 4090 | Vulkan | Russian | 3 | 335× | 335× | 10.761 s |

The x86-64 binaries were cross-compiled on Apple Silicon using cargo-zigbuild 0.25.0 and Zig 0.17.1. The Windows binary ran on Windows 11 and the glibc 2.31 Linux build ran inside WSL2. On CPU both transcribed the [fixture WAV](../tests/fixtures/ru.wav) with local weights. SHA-256 over the text with a trailing LF matched macOS CPU and Metal, `454a37a181e2da2b5a17a8ed3887cb0d6852072d7f26ee1a2e9e82d48f258bae`.

Earlier builds without `compute_s` ran on Debian under QEMU and under Wine without a GPU. Auto selected the CPU. Explicit AMD returned an error. Blink 1.1.0 separately returned `Invalid encoder output`. Its cause remains unknown.

<a id="early-mac"></a>
## Earlier MacBook measurements · December 16

These are **full warmed SDK calls** on two earlier local builds. They include file reads, decoding, inference, word timing and delivery. Downloads, browser launch and initial warm-up were outside the timer. Both builds already supported multiple languages and word timings. The later build improved Rust/WASM computation, weight preparation and WebGPU communication.

| Recording | Browser and backend | Before | After | Gain |
| --- | --- | ---: | ---: | ---: |
| 60 min Opus | Chrome WebGPU | 6.73 s | 6.00 s | 1.12× |
| 60 min Opus | WebKit WebGPU | 9.95 s | 8.47 s | 1.18× |
| 60 min Opus | Chrome CPU | 209.04 s | 37.11 s | 5.63× |
| 2 min WAV | Chrome CPU | 7.27 s | 1.36 s | 5.35× |
| 2 min WAV | Firefox CPU | 7.32 s | 3.28 s | 2.23× |

The table gives medians of three calls, except the hour on CPU, which had one call per build. An empty page loaded the SDK, warmed it with the 5.4-second fixture and passed the same recording to each build. The WAV came from the opening of the book before Opus compression. All text and timing hashes matched within each pair, as did the full first-pass segment arrays.

Chrome reported 12 logical cores and 16 GB via its browser memory hint, allowing six CPU workers. Firefox supplied no memory hint and used two workers. On the later build, one Chrome worker took 5.68 and 5.71 s for the two-minute WAV. Six workers on the Russian hour used roughly 1.36 GiB of WASM linear memory, measured by summing `memory.buffer.byteLength` after recognition. Process memory differs.

<a id="time-to-text"></a>
## Time to readable text in Instant Voice to Text

Chrome 159 on the MacBook Pro M4 Pro, WebGPU, 1280 × 720, normal motion, playback paused. Both one-hour examples used automatic speaker analysis. Each number is the median wall time in seconds from the sample click to a DOM update across four warm runs. The [20 individual runs](browser-ui.csv) include the first run for each combination as run 0. Those four startup runs use locally supplied model archives and are excluded from the medians.

| Recording | Build | First paragraph | Seven paragraphs | New file available | Labels complete |
| --- | --- | ---: | ---: | ---: | ---: |
| English | Preview | 0.151 | 2.674 | 7.924 | 7.924 |
| English | Early text | 0.121 | 0.286 | 6.276 | 7.911 |
| Russian | Preview | 0.143 | 2.571 | 7.873 | 7.873 |
| Russian | Early text | 0.165 | 0.395 | 6.396 | 7.786 |

The preview sent one segment, then up to 96, and waited for labels before enabling **New file**. The new build sends one segment, then up to eight, then full batches. It enables **New file** as soon as recognition finishes. Seven paragraphs provide a fixed reading sample across runs. The first paragraph varied and the total time changed little. Downloads, UI timing and speaker work remain outside the displayed ASR multiplier.

The final TXT hashes matched across all ten runs per language, with 274 lines in English and 277 in Russian. Neither build requested animation frames or called `putImageData` during unattended processing. These counters measure page activity and cannot estimate GPU utilization. See [how to measure the current build](benchmarks.md#reading-latency).

<a id="long-files"></a>
## Transcript search

In the 20-second build, `лодка` and `в лодке` share the paragraph at 55:58. The paraphrase `чаепитие на берегу` finds 42:30 in *Обыкновенная история*. In English, `crying girl` finds 12:30. The [query fixture](../tests/fixtures/search.json) stores spoken positions in seconds so that a different paragraph boundary does not silently move the target.

On these recordings, at least one target appeared for 12 of 12 Russian paraphrases and 9 of 12 English ones. None of the 13 unrelated queries returned a hit. The three misses were `sobbing young lady`, `an animal tormented by kids` and `what fell out of his hands while reading`. The results depend on the recognized words and which ones share a paragraph.

The table below uses the two original readings of *White Nights* from an earlier version.

Chrome 159.0.8154.59 on the MacBook Pro M4 Pro ran the local app with the two one-hour samples. The CPU worker indexed existing timestamped paragraphs. After warm-up the browser was offline. These are input-to-layout measurements, separate from ASR time and the first download. [Repeat the benchmark](benchmarks.md#transcript-search).

| Sample | Paragraphs | Query runs | Median | 95th percentile | Target present | Unrelated queries with no hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian | 277 | 95 | 2.1 ms | 5.9 ms | 9/12 | 7/7 |
| English | 274 | 90 | 2.7 ms | 6.8 ms | 10/12 | 6/6 |

The [archived queries and target timestamps](https://github.com/pfrankov/tinyasr-gpu/blob/8becc5c065c5ed89fa7b68014bbc180f12f1ff4b/tests/fixtures/search.json) are a small diagnostic set used for tuning. A hit means that at least one target appeared anywhere in the chronological list. It says nothing about the relevance of the other entries. For example, `девочка осталась сиротой` found the reference to losing both parents at 57:56, while `an animal tormented by kids` missed the kitten at 37:34. This check cannot predict accuracy on unrelated recordings or languages.

The [browser test](../tests/search.mjs) verifies one cursor, keyboard navigation in both directions, position retention while loading, responsive highlighting, seeking, byte-identical TXT, offline reuse, worker shutdown and independent cache removal. The [recovery test](../tests/search-recovery.mjs) covers cancelled and corrupted downloads, explicit retry, streaming, regrouping, rapid edits, simulated idle time and a German recording with persistent storage blocked.

## Microphone recording

[Current longer recording checks](file-windows.md) compare the shared 20-second clock with the previous 16-second build. Time to the first visible word is measured with live drafts enabled. The historical results below retain the original hardware and capture settings.

The [recorder](../web/microphone.js) starts after **Record** and permission. A Web Audio worklet sends 16 kHz mono blocks without connecting to the speakers. The [live source](../web/live-audio.js) stores PCM16 once. Speech and voice workers independently read those same samples during capture. The recording clock excludes pauses. Finishing releases the microphone and audio context, then leaves a seekable WAV for playback, download and a second pass.

The [speech worker](../web/live-asr.js) revises the newest phrase. With 22 seconds buffered, the shared 20-second window has enough context to choose an immutable low-energy cut. Pausing flushes the last block. A draft that exactly covers the final samples can be reused. The [voice reader](../web/voice-batches.js) keeps complete observations and revises the current one. Its final grouping uses the [same grid as file input](diarization.md#live-microphone-and-file-consistency). Drafts stay out of the personal vocabulary, search and export.

On an M4 Pro, Chrome 159.0.8154.110 recorded speech through its virtual microphone on WebGPU and CPU. Firefox 162.0 and Playwright WebKit 27.2 used a 48 kHz Web Audio input on CPU. The checks covered the personal dictionary, playback, search, TXT export, **Improve** and re-uploading the downloaded WAV. No physical microphone was opened.

These individual checks predate the [word latency improvements](#word-latency). They used prepared model weights on the same Mac. The two readers alternate every eight seconds. The input starts with about 1.02 seconds of silence. First words and speaker labels are timed from the start of capture. The last column starts at the finish click and includes final speaker grouping. The earlier version at `69c8567` first showed text after Stop.

| Source and backend | First words | Second speaker label | Stop to complete result |
| --- | ---: | ---: | ---: |
| Earlier 29 s, WebGPU | 29.24 s | After stop | 160 ms |
| Live 29 s, WebGPU | 1.56 s | 10.29 s | 71 ms |
| Earlier 29 s, CPU | 29.86 s | After stop | 1,430 ms |
| Live 29 s, CPU | 1.64 s | 10.52 s | 558 ms |
| Live 5 min, WebGPU | 1.58 s | 10.31 s | 101 ms |
| Live 5 min, CPU | 1.62 s | 10.53 s | 673 ms |

In the five-minute CPU run the result view showed confirmed paragraphs at 26 ms. Speaker grouping finished at 153 ms. Only the last speech window, 284.52–300.088 seconds, ran after Stop. All text was visible at 667 ms. A separate CPU run with several concurrent browser checks took 2,316 ms to finish. Actual latency depends on device load and the length of the unfinished phrase.

Live processing trades more computation for earlier feedback. The displayed ASR time includes active work on provisional phrases. It excludes pauses, waiting for audio and downloads. A cold start or a slow device can leave a backlog when recording ends. [Run the microphone checks](benchmarks.md#live-microphone) to measure those effects on another machine.

The browser now requests the speech and speaker weights while loading WebAssembly. In a controlled test, we delayed each WASM and model response by 1.5 seconds in fresh Chrome profiles. With the Russian fixture the median time from capture to first text went from 3.817 s at `4bd3a9d` to 2.211 s across three pairs. This measures overlapping delays. Real first-use latency depends on the connection. The [control test](../tests/microphone-controls.mjs) holds the WASM response until it has checked all five English model requests.

- [Live rendering](../tests/live-transcript.mjs) runs in the Pages check without a microphone or weights. It replays voice revisions and moving draft boundaries at 360 and 1,220 pixels, checks word positions and the reading anchor, and verifies reduced motion. The preview can keep a paragraph break across a pause. This affects only the live layout.
- [Two speakers](../tests/microphone-live.mjs) checks both labels before Stop, samples visible frames during the transition to the reader and verifies timestamped TXT parity with the downloaded WAV. The microphone closes first. The last preview stays on screen for up to 200 ms while the workers finish. If more time is needed, the reader keeps provisional labels until the final grouping arrives. Only confirmed text enters search and export.
- [Real-time input](../tests/microphone.mjs) ran for five minutes in Chrome. The speech and speaker engines remained active during capture. With the page offline from 75 seconds onward, the resulting 300.112-second WAV still supported transcription, search, export and a second pass.
- [Live SDK](../tests/live-sdk.mjs) feeds the packaged module in stages up to 100.25 seconds. It checks draft replacement, exact segment and speaker parity, word scores, voice worker failure and cancellation. Finishing after a flush with unchanged audio required no new speaker observations.
- [Hour-long input](../tests/microphone-hour.mjs) fed the English hour through the capture worklet using an accelerated `OfflineAudioContext`. The resulting WAV contained 57,600,000 samples and occupied 115,200,044 bytes including the header. Both speakers appeared. Uploading the saved WAV in the same configuration gave a byte-identical timestamped TXT. This test measures recording capacity and input parity. It does not test an hour of background operation or device sleep.
- [Control and interruption checks](../tests/microphone-controls.mjs) cover access denial, a late grant after cancellation, pause and resume, accidental reloads and file drops, missing hardware and release on navigation. They also check recovery if the system suspends the context, the input stops or the processor fails.

Run from the repository root after `npm run standalone`. Follow [the browser test setup](#repeat-the-checks) for Playwright and the model archives. Chromium uses the speech fixture in place of a hardware device. The public checks use actual downloads in fresh browser profiles.

```sh
export CHROME_CHANNEL=chrome
node tests/pages.mjs
node tests/microphone-controls.mjs
node tests/microphone-controls.mjs --standalone
node tests/microphone.mjs
CPU=1 node tests/microphone.mjs
node tests/microphone.mjs --standalone
node tests/microphone.mjs --retry
node tests/microphone.mjs --long
node tests/microphone-live.mjs
CPU=1 node tests/microphone-live.mjs --standalone
node tests/microphone-live.mjs --long
node tests/live-sdk.mjs
CPU=1 node tests/live-sdk.mjs
node tests/microphone-hour.mjs
node tests/microphone-hour.mjs --realtime
CPU=1 BROWSER=webkit node tests/microphone.mjs
CPU=1 BROWSER=firefox node tests/microphone.mjs
node tests/microphone.mjs --public
node tests/microphone-live.mjs --public
node tests/microphone-hour.mjs --public
```

<a id="live-efficiency"></a>
### CPU and GPU work during microphone recording

The [recording source](../web/live-audio.js) stores every sample. Each 128 ms microphone message contains two 64 ms intervals for the signal check. During speech, the recognizer can update as often as every 128 ms. On quiet, steady input it waits for changes in level or frequency content. It rechecks such audio after two seconds for speech and eight for speaker grouping. Digital silence and noise-like signals below −66 dBFS peak can stay idle. An extremely faint whisper in that range may have to wait for a louder sound, a complete window, Pause or Stop. Every confirmed segment includes its original audio.

The app disables drafts while the tab is hidden. Complete speech windows and speaker observations continue. Returning to the tab requests an immediate update. The SDK also skips provisional speaker grouping if no listener consumes it. When recognition falls at least one microphone block behind, the view shows accumulated words immediately and animates only the newest one.

During a take, the recognizer reuses filter-bank frames and convolution results only where their complete inputs still match. It keeps at most 128 predictor states for matching token sequences. Attention still sees the whole current phrase. The model recomputes word scores on every pass. These caches last for one take. They never enter the personal dictionary.

#### Time to readable words

The December 19 comparison covers [the earlier preview engine](https://github.com/pfrankov/tinyasr-gpu/commit/1e036eeb5b18384f4a4de6045e2dcbf9efca5d70) and [the recording changes](https://github.com/pfrankov/tinyasr-gpu/commit/c8e27d61a1166c19109fefae17a8d56bab78a478). The MacBook Pro M4 Pro ran Chrome 159.0.8154.110. The Windows desktop with an RTX 4090 ran Chrome 158.0.8127.36. [Reproduction steps](benchmarks.md#live-load) cover both the real-time and fixed-input tests. Each comparison pairs identical PCM on the same computer. Local FFmpeg builds produced different PCM hashes across machines.

All times below are **before → after** in milliseconds. The [word test](benchmarks.md#word-latency) ran four pairs per language and backend on the Mac, three on Windows. It pooled the matching words in the two clips. Each build matched 59 of 61 hand-marked words. The first appearance uses the first frame at half opacity. The stable measurement starts at the same spoken word ending and waits until the word stays correct. Stop includes final speaker grouping. The browser had already loaded both models.

| Computer | Backend | First median | First P90 | Stable median | Stable P90 | Stop to result, median |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | WebGPU | 167.5 → 153.5 | 416 → 411 | 183.0 → 163.0 | 462 → 436 | 50.0 → 37.5 |
| MacBook Pro M4 Pro | WASM CPU | 607.0 → 476.0 | 1,163 → 1,225 | 621.5 → 481.0 | 1,262 → 1,283 | 574.0 → 559.5 |
| Windows RTX 4090 | WebGPU | 276.0 → 221.0 | 695 → 567 | 276.0 → 221.0 | 695 → 567 | 141.5 → 120.5 |

The median first appearance improved on all three paths. Some words can still take longer, particularly on CPU. On the Mac's CPU, first appearance P90 rose by 62 ms across both clips. It improved from 1,262 to 1,156 ms in Russian and rose from 1,144 to 1,225 ms in English. The inference interval still depends on the cost of the last update.

#### Work during recording

The separate load test uses three pairs per input. Each row shows the mean per take. Speech pools the 13.4 s Russian and 16 s English clips. Room noise lasts 16 s. The two 32 s inputs cover alternating speech and pauses, and continuous speech with the preview switched off. The last case models the hidden-tab policy while Chrome stays in the foreground. CPU time covers the isolated Chrome instance. GPU timestamps cover both models' compute passes. Times can overlap.

| Computer | Backend | Input | CPU ms | CPU instructions | GPU ms | GPU workgroups | Speech drafts |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | WebGPU | Speech | 2,425 → 1,806 (−25.5%) | −42.6% | 1,756 → 1,759 (+0.1%) | −22.0% | 103.8 → 109.8 |
| MacBook Pro M4 Pro | WebGPU | Room noise | 1,913 → 408 (−78.7%) | −84.9% | 2,119 → 351 (−83.5%) | −93.9% | 123.3 → 10.0 |
| MacBook Pro M4 Pro | WebGPU | Speech with pauses | 4,210 → 2,721 (−35.4%) | −69.5% | 3,981 → 2,389 (−40.0%) | −66.5% | 238.0 → 137.3 |
| MacBook Pro M4 Pro | WebGPU | Hidden previews | 5,191 → 598 (−88.5%) | −94.6% | 3,651 → 320 (−91.2%) | −97.5% | 229.7 → 0.0 |
| MacBook Pro M4 Pro | WASM CPU | Speech | 8,415 → 8,293 (−1.4%) | −0.5% | — | — | 29.3 → 29.2 |
| MacBook Pro M4 Pro | WASM CPU | Room noise | 8,350 → 3,516 (−57.9%) | −59.0% | — | — | 30.7 → 9.0 |
| MacBook Pro M4 Pro | WASM CPU | Speech with pauses | 18,319 → 14,303 (−21.9%) | −21.9% | — | — | 56.0 → 44.0 |
| MacBook Pro M4 Pro | WASM CPU | Hidden previews | 19,295 → 2,786 (−85.6%) | −86.6% | — | — | 56.3 → 0.0 |
| Windows RTX 4090 | WebGPU | Speech | 1,733 → 1,110 (−35.9%) | — | 2,551 → 2,826 (+10.8%) | −15.7% | 65.0 → 76.3 |
| Windows RTX 4090 | WebGPU | Room noise | 837 → 227 (−72.9%) | — | 3,045 → 557 (−81.7%) | −88.9% | 78.3 → 10.0 |
| Windows RTX 4090 | WebGPU | Speech with pauses | 2,838 → 1,396 (−50.8%) | — | 5,887 → 4,839 (−17.8%) | −53.6% | 137.7 → 110.7 |
| Windows RTX 4090 | WebGPU | Hidden previews | 3,406 → 292 (−91.4%) | — | 5,911 → 648 (−89.0%) | −95.7% | 138.0 → 0.0 |

The largest reduction came from skipping drafts while hidden. On the Mac's CPU the change in continuous speech was small. On Windows, continuous speech used 35.9% less Chrome CPU time. The application produced 17.4% more drafts in the same time. GPU compute time increased 10.8% even though the total workgroup count fell 15.7%. Workgroups vary in size and cost. The separately sampled board power rose from 24.85 to 26.56 W for those short clips.

On the Mac with WebGPU, Chrome used 35.4% less CPU time and GPU compute took 40.0% less time on the recording with pauses. For continuous speech, Chrome ran 42.6% fewer CPU instructions and used 25.5% less CPU time. GPU compute time stayed within 0.2% as the app produced more drafts. The fixed schedule below holds the number of drafts constant.

A separate GPU job sometimes occupied the Mac. We repeated affected measurements in idle periods, allowing a separate start and warm-up for each take. The screening rule excluded a take if six of eight consecutive half-second samples showed both GPU power above 12 W and GPU activity above 75%. The results include three complete pairs per input. Other desktop activity can still affect the machine's power and temperature.

#### Longer conversation and power readings

The [96-second test](benchmarks.md#live-load) alternated two speakers with quiet stretches on WebGPU. Each pair ran both builds, reversing their order on the next pair. The Mac completed four pairs and Windows completed two. These runs used external sensor readings without GPU timing hooks. The table shows means per take except for the median time after Stop.

| Computer | Chrome CPU time | GPU activity | GPU power | GPU temperature | Stop to result |
| --- | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | 13.38 → 6.16 s | 15.8 → 12.8% | 1.57 → 1.04 W | 53.3 → 55.4 °C | 22.5 → 53.5 ms |
| Windows RTX 4090 | 7.39 → 3.95 s | 18.7 → 12.7% | 21.13 → 20.17 W | 44.0 → 44.0 °C | 90 → 140 ms |

**Lower browser work did not establish a cooler laptop.** On the Mac, CPU time in Chrome fell 53.9%, CPU instructions fell 65.8% and the process energy counter fell 59.4%. The machine-wide readings moved in different directions. GPU power fell 34%, but CPU power rose from 3.60 to 4.76 W. Mean power for the entire chip rose from 7.38 to 8.07 W. The average CPU temperature rose from 48.8 to 51.1 °C. The Mac ran other applications throughout. The readings include both the initial four runs and the four repeats prompted by this discrepancy.

The [measurements by take](recording-power.csv) include half-second samples averaged over each take, excluding one second at either end. Apple readings cover the machine and NVIDIA readings cover the board. Other applications share both. They cannot predict the temperature of another laptop. The [individual runs](live-efficiency.jsonl) include the input and output hashes, word delays, CPU time, GPU work and fixed-schedule results.

#### Identical GPU inputs

The [fixed schedule](benchmarks.md#live-load) feeds both versions the same 16 growing windows. It removes a source of variation in live runs, where faster inference can fit more drafts into the same recording. The times are medians of ten runs of all 16 windows. Each row compares SHA-256 hashes of the projections within the same backend and checkpoint. The Amharic checkpoint exercises a second encoder on the same PCM. This checks numerical parity, with no claim about recognition quality in Amharic.

| Computer and checkpoint | GPU compute per run | Workgroups per run | Matching projections |
| --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro · en-ru-uk | 190.55 → 173.38 ms | 959,436 → 713,900 | 16/16 |
| MacBook Pro M4 Pro · am | 231.18 → 210.17 ms | 1,254,487 → 842,372 | 16/16 |
| Windows with RTX 4090 · en-ru-uk | 101.81 → 93.72 ms | 959,436 → 713,900 | 16/16 |

The GPU handles incomplete matrix tiles in groups of 16 rows, retaining the original accumulation order. One live Russian window now uploads 118,528 bytes of operator parameters for 463 dispatches, down from 355,584 bytes. The [device check](../tests/live-encoder.mjs) covers a change to earlier samples, a file batch between previews, two consecutive takes and GPU loss during an update.

#### Recognition and recording checks

On the Mac, all 356 clips in the Russian FLEURS development split produced identical segment hashes within each backend, including words, times and score margins. The corpus covers 3,883.56 seconds with 6,501 reference words. Both the previous and new versions made 385 word errors (5.92% WER, 2.15% CER). Each clip supplied an incomplete draft before the remaining samples arrived. This checks final accuracy independently of display timing.

An additional check used 31 Russian and 34 English words synthesized individually with the macOS Milena and Samantha voices. Word endings came from the last 5 ms interval above −48 dBFS peak in each isolated word. The builds matched the same 61 words and produced identical final results within each backend. With two pairs per language, the Windows median first appearance improved from 138 to 113 ms on WebGPU and from 823 to 780 ms on CPU. WebGPU stable P90 rose from 946 to 1,415 ms on this synthetic input. On the Mac CPU, first appearance rose from 453 to 481 ms and the stable median improved from 563 to 539 ms.

For a separate stress test on the Mac, we attenuated the ordinary speech clips to approximately −45 dBFS RMS and mixed them with the room noise. One pair per language and backend matched the same 34 of 61 words. Both CPU and WebGPU returned exactly the same final results as their earlier builds. Recognition was poor in this mix. The trial confirms parity on this input and gives no assurance that very quiet speech will be recognized. Median first appearance was 186 → 191 ms on WebGPU and 753 → 845 ms on CPU.

The accelerated Web Audio test covered one hour of English input. It produced a 115,200,044-byte WAV and two speakers. Re-uploading the WAV reproduced the timestamped TXT exactly. The separate browser checks use a virtual microphone. No physical microphone or private recording was used.

<a id="word-latency"></a>
### Word latency during recording

We compared [the earlier recording view](https://github.com/pfrankov/tinyasr-gpu/commit/a5fdb868607f94ffd24c8428f8b7015c45a27d3d) with the faster preview in Chrome 159.0.8154.110 on a MacBook Pro with an M4 Pro. The [benchmark](benchmarks.md#word-latency) fed two fixed recordings at real speed, with speaker detection enabled and the models warmed up. Each language and backend ran three pairs in alternating order. [Raw results](live-words.jsonl) include the word delays and input and output digests.

The table shows **before → after**. Times are milliseconds from the approximate end of a spoken word to the first frame where the correct word reached 50% opacity. The stable median counts the time until it stayed correct. A single-word update increases the draft length by one word before animation. The combined rows pool individual observations from both languages.

| Backend | Speech | Median | P90 | Stable median | Single-word updates |
| --- | --- | ---: | ---: | ---: | ---: |
| WebGPU | Russian | 382 → 152 | 907 → 489 | 488 → 194 | 20% → 83% |
| WebGPU | English | 486 → 151 | 959 → 359 | 486 → 151 | 25% → 74% |
| WebGPU | Both | 463 → 152 | 930 → 396 | 488 → 161 | 23% → 78% |
| WASM CPU | Russian | 868 → 559 | 2452 → 1632 | 868 → 663 | 24% → 31% |
| WASM CPU | English | 942 → 508 | 2121 → 1138 | 942 → 508 | 0% → 49% |
| WASM CPU | Both | 935 → 521 | 2312 → 1292 | 935 → 556 | 12% → 41% |

The final transcript matched 59 of 61 hand-marked words on both builds. Within each backend, the final text, word timing, score margins and speaker turns matched across builds and against recognition of each saved WAV. These clips check output parity. Short words can still arrive together and the live draft can change as more speech arrives.

#### Compute and completion time

The preview checks for new audio as often as every 128 ms and spaces requests farther apart when inference takes longer. More frequent drafts use more compute during recording. Active ASR time below is the mean across both clips together (29.4 s of audio) per pair. The Stop column is the median time from end of input to final speech and speaker results. The last column counts all updates that increased the word count across three runs of both clips.

| Backend | Active ASR (s) | Stop to result (ms) | Updates |
| --- | ---: | ---: | ---: |
| WebGPU | 1.37 → 5.31 | 62 → 37 | 66 → 153 |
| WASM CPU | 8.50 → 13.36 | 816 → 703 | 52 → 90 |

The CPU reuses only convolution outputs whose entire input still matches. Attention still runs on the full phrase. The [model test](../src/graph.rs) checks bit-for-bit equality against full CPU inference when the input grows, shrinks or changes, using both supported architectures. The [recording view test](../tests/live-transcript.mjs) covers fast appends, uncertain endings, silence, cancellation and reduced motion. File uploads and SDK calls without an `onPartial` handler skip speculative ASR work.

#### Recognition quality on Russian speech

The [live corpus check](benchmarks.md#corpora-and-accuracy) used all 356 recordings in the Russian FLEURS development split, totaling 3,883.56 seconds and 6,501 reference words. For each recording we waited for the model to process a draft before sending the remaining samples. This accelerated check isolates the final ASR result. It does not measure real-time latency or score speaker identification.

| Backend | Word errors | Word error rate | Character error rate | Identical segment digests |
| --- | ---: | ---: | ---: | ---: |
| WebGPU | 385 → 385 | 5.92% → 5.92% | 2.15% → 2.15% | 356/356 |
| WASM CPU | 385 → 385 | 5.92% → 5.92% | 2.15% → 2.15% | 356/356 |

The digests include the final text, word positions, timestamps and score margins. Error rates compare each build with the human references. The last column compares the two builds directly.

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
- The English sample shows 243 timestamped lines, including the change at 28:18 inside one of 242 ASR paragraphs. The Russian sample has 240 paragraphs, all unlabelled. Earlier *White Nights* runs used 277 Russian paragraphs, then 279 with the [new pause detector](optimization/). See [combined measurements](diarization.md#combined-processing). The following checks refer to the earlier release.
- In a signed-out Chrome session on the [public GitHub Pages site](https://pfrankov.github.io/tinyasr-gpu/), neither weights nor audio were fetched before the first click. We tested each language in a fresh profile with real model downloads. Both hours finished on WebGPU. Seeking to 30:28 kept the player paused and scrolled the transcript. All 273 English and 277 Russian timestamps and paragraphs matched both copy and TXT. With WebGPU disabled in Chrome, Auto transcribed the [5.4-second fixture](../tests/fixtures/ru.wav) on the CPU.
- The [archived Russian control](../tests/fixtures/white-nights-ru.opus) was cut at 00:00:28.920–01:00:28.920 from the [LibriVox reading of White Nights](https://librivox.org/557). It is 2,432,266 bytes and decodes to 57,600,000 mono samples at 16 kHz. The [original reproduction script](https://github.com/pfrankov/tinyasr-gpu/blob/8becc5c065c5ed89fa7b68014bbc180f12f1ff4b/scripts/verify_demo.py) uses the M4B, FFmpeg 9.0.2 and libopus 1.6.1.
- The [English sample](../web/example-en.opus) is 2,487,574 bytes and has the same sample count. It joins two chapters of [Constance Garnett’s translation](https://librivox.org/white-nights-other-stories-by-fyodor-dostoyevsky/). See [exact cuts](../NOTICE.md). Three-second Ogg pages saved 62,883 bytes without changing audio packet hashes or the Metal CLI transcript.
- Under `/tinyasr-gpu/` the English sample completed on WebGPU in Chrome and WebKit and on the CPU in Firefox. All returned 273 paragraphs. The last starts at 59:54. We checked the opening, chapter transition and ending. Chrome also processed the Russian hour through 59:44. In both languages, copy requests and downloaded UTF-8 files matched the displayed timestamp and text of every paragraph. Tests captured clipboard writes without changing the system clipboard. Reads never exceeded 524,288 bytes.
- In a clean English Chrome profile, the standalone file downloaded `en-ru-uk.tzf.gz` from GitHub with one network request. After disconnecting and reopening the HTML, both examples completed and exported TXT files. Other automated tests served verified local copies of the pinned archive.
- Combining 356 Russian FLEURS dev WAVs in filename order produced 3,883.56 s of speech. We also encoded a stereo 44.1 kHz AAC M4A. Chrome WebGPU returned 294 nonempty segments in both offline cases. The last started at 01:04:37. The earlier build supported both plain and timed exports. The current app always exports timestamps. A separate 01:01:05 English WAV yielded 278 paragraphs through 01:01:00. AAC may include tens of milliseconds of padding. These concatenated clips test duration and export, not conversational accuracy.

<a id="languages"></a>
## Language coverage

With the 20-second first pass, Chrome 159 on a MacBook Pro M4 Pro produced the same initial and improved text on CPU and WebGPU for all 94 language codes. A separate Chrome run on Windows with an RTX 4090 checked the batched decoder against sequential WASM on the same GPU projection. All 94 passed the text, frame and confidence checks. The GPU queue held one submission at a time with up to eight beam dispatches. [Samples, checksums and results](file-windows/language-samples.csv) · [Additional sources](file-windows/extra-audio.csv)

These checks used 74 distinct recordings. Some dialects and alternative writing systems used the same speech. Matching the two decoders checks compatibility. The [word error study](file-windows.md) covers Russian, English and Ukrainian.

### Earlier catalog checks

In the earlier 16-second build, [batched and sequential decoding](../tests/gpu-batch.mjs) matched for all 94 codes on text, token frames, lengths and levels. Tests covered silence, repetition and varying windows up to 16 seconds, with a near-full group for three architectures.

Chrome WebGPU and CPU also returned identical text for all 94 codes across 74 distinct speech recordings. Several dialects and scripts reused the same input. This establishes compatibility only. Against upstream greedy TinyASR, 90 of 94 transcripts matched. Two differed by a comma (`el`, `hi-Deva`) and two by one word (`pt`, `si`).

The catalog required 37 requests for pinned packages. The loader verified sizes and SHA-256 before and after decompression. The four most recent packages remained in IndexedDB. A separate clean profile downloaded the Russian package over HTTPS and reused it offline.

<a id="accuracy"></a>
## Accuracy on individual recordings

[Google FLEURS Russian](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/ru_ru) is distributed under CC BY 4.0. The runs used original WAVs, `en-ru-uk.tzf` language slot 1, quiet cuts within 16 seconds, 10 ms feature steps and greedy TDT decoding.

| Split | Files | Reference words | WebGPU and WASM CPU word errors | WER | Native MLX 0.3.1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Dev | 356 | 6,501 | 385 | 5.92% | 379 errors, 5.83% |
| Test | 775 | 15,105 | 946 | 6.26% | 950 errors, 6.29% |

[WER scoring](../native/tinyasr_cuda/score.py) counts substitutions, deletions and insertions after NFKC normalization, lowercasing, mapping Cyrillic io to ie and splitting into words. All files produced text. We included the six empty internal windows on dev and ten on test. Chrome WebGPU and CPU transcripts matched on every file, including case and punctuation. Native Vulkan through MoltenVK on the MacBook also matched WebGPU on all 356 dev files. Rounding can vary with adapters and drivers.

In a separate earlier serial SDK test on the MacBook, full calls summed to 11.24 s on WebGPU and 172.52 s on CPU for the 3,883.56 s dev set. On the 8,993.82 s test set they totaled 25.19 s and 402.45 s. Each short file used one worker. These include reading, decoding, processing, messaging and assembly. Downloads, browser launch and file selection were excluded. Other development work was active on the machine.

Text-only SHA-256 digests use one UTF-8 `filename<TAB>text<LF>` line per file, sorted by filename.

| Split | SHA-256 |
| --- | --- |
| Dev | `fecd52abd11b18b86e2c26c46cca184cb0f69bd23e21e1976fd29935d64828b9` |
| Test | `e35d5919c2d2700ecd8bddef843eef3ad933fbe0e5d4693b163cf63d3caa166c` |

<a id="limits"></a>
## Verification scope and limits

- We checked the interface language, initial audio language and sample for `ru-RU`, `en-US`, `en-GB` and `fr-FR`. Opening the page did not fetch audio or weights. After the English hour in Chrome we selected Russian and transcribed a Russian WAV. The UI stayed in English and the app reused the speech package. Russian and English use separate search files.
- The earlier [parallel download check](benchmarks.md#parallel-model-downloads) passed in Chrome 159, Playwright WebKit 27.2 and Firefox 162 on macOS, and Chrome 158 and Edge 159 on Windows. We held the responses until all five requests of that build were in flight, then released speech first. The transcript and literal matches were available while speaker and search files were still pending. The new [ranking measurement](ranking/#first-download) includes a sixth file for Russian.
- Tests covered the system theme and manual overrides, reduced motion, dropping files on the header, text and footer, busy-state handling, repeated jobs and keeping the previous result when a replacement file fails.
- With a simulated clock, the standalone page released six workers after one idle minute. We then sought to 30:00 while paused, exported all 277 paragraphs and ran another file offline. Chrome, WebKit and Firefox postponed cleanup when a new job started.
- The player regression tests use real metadata and paused seeks. They simulate Play, Pause and clock progression. The video tests additionally use native playback with the media element muted. Tests covered highlighting, independent scrolling, returning to the current phrase, search, word clicks and the timeline. Word timings are approximate.
- For the [recorded demo](../README.md), we downloaded all three model files in a fresh Chrome session, selected the second reader at 28:18 and captured the player's audio. We listened to the two spoken lines and verified that the exported MP4 was silent before Play and after Pause.
- In Chrome, the player height and waveform position stayed fixed from the speech model download through the final transcript. The controls fit at viewport widths from 320 to 1,920 px. With the Russian interface and the English sample, the full language and word count fit on one line at desktop widths.
- For Russian Ogg, WebKit reported 4,015.98 s, Chrome 3,600.0065 s and Firefox 3,600 s. For English Ogg, WebKit reported 3,687.3 s and Chrome 3,600.0065 s. The app uses the decoded sample count for the final timeline and export.
- Chrome tests covered WebGPU and CPU, missing API, null adapter, timeout, denied device creation, device loss on the second window and during a batch, cancellation and partial TXT. The 37.8 s and 135 s fixtures matched uninterrupted CPU runs on segment boundaries and text. Strict WebGPU reported an error on device loss.
- A test worker on real GPU hardware reported four logical cores, 4 GB RAM and a 128 MiB buffer limit, with GPU timestamp queries disabled. The Russian hour took 19 groups including the first segment, compared with four by default. The timed segment hash was unchanged. We did not use a physical 4 GB device.
- Playwright WebKit 27.2 ran the sample on WebGPU and CPU. Firefox 162.0 ran on CPU in auto and forced CPU modes.
- On macOS arm64 the Rust CLI ran on Metal and as a CPU-only build. WAV, FLAC, MP3 and M4A, including stereo 44.1 kHz, decoded successfully. Silence produced no words. Corrupt WAV and altered weights were rejected.
- The native Python package passed 46 tests and real-file Metal and hybrid checks including streaming splits. The MacBook compiled both offline profiles. The standard Core ML plan preferred the Neural Engine for seven convolutions. Physical Neural Engine utilization was not measured.
- CUDA ran on the RTX 4090 in WSL2. We built Vulkan support for AMD Radeon but had no physical AMD card to verify it.
- An independent project imported both the local npm package and the standalone module. TypeScript 5.9.3 in strict mode checked the declarations, `segment` event and README example. The esbuild bundle succeeded.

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
