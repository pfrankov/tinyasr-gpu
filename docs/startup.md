# How long does a one-hour file take?

December 18, 2026 · [Open Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/) · [All 128 runs](startup-runs.csv) · [Repeat the comparison](benchmarks.md#measuring-file-startup) · [Other browser measurements](web-performance.md)

The arrows compare [817f8a4](https://github.com/pfrankov/tinyasr-gpu/commit/817f8a4c675edc345141d17221f777f360473f92) with [97b9298](https://github.com/pfrankov/tinyasr-gpu/commit/97b92981efdf52f987ce6db7816f5ddcc1f99683). Both builds already start missing downloads when a file enters the page or the picker opens. Neither build fetches models just because someone visits the page. See the [later comparison](optimization/) for updated pause detection and read scheduling.

At 100 Mbit/s with an empty cache, the Russian hour finished with speaker analysis **1.61 s sooner on the MacBook** and **1.56 s sooner on Windows** after file selection. The median first semantic search took about 8 ms on the Mac and 6 ms on Windows.

The Mac showed mixed results when transfer time was small. At 1 Gbit/s, the median time to the first paragraph fell from 0.16 to 0.11 s while the complete result took 0.65 s longer. With saved models the pooled Russian picker median increased by 0.13 s on the Mac and fell by 0.11 s on Windows. The [individual runs](startup-runs.csv) show substantial variation on the Mac.

## What the timings mean

- **First** ends when the first paragraph appears in the document.
- **All text** ends when the whole transcript is ready to read or export.
- **With speakers** ends after the app has finished speaker analysis and updated the document. **Time saved** compares this interval. A positive value means less time waiting.
- **First search** starts when the user pastes a phrase into the empty search field after processing. It includes the time to highlight and lay out the matching passage.

The first three clocks start when the browser receives the file. For the picker, the script allows three seconds between opening the dialog and choosing the file. For a drop, it supplies the file immediately. The CSV also reports the measured selection delay and the entire interval from the initial gesture through speaker labels in `wallMs`. There is no reason to hold a file over the page or leave the picker open deliberately.

## Empty model cache

Loading weights, preparing WebGPU and decoding the file can overlap. The connection here is shared by all five model files, with a 50 ms response delay per file. The 75.1 MB Russian download alone needs roughly six seconds at 100 Mbit/s. Three of those seconds can overlap file selection. Real servers, browser buffering and connection speeds vary.

### MacBook Pro M4 Pro

| Recording and action | Mbit/s | Pairs | First (s) | All text (s) | With speakers (s) | Time saved | First search (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian · 3 s picker | 100 | 4 | 3.66 → 1.03 | 9.69 → 7.37 | 10.14 → 8.52 | +15.9% | 81.7 → 7.9 |
| Russian · immediate drop | 100 | 4 | 6.67 → 3.98 | 12.94 → 10.19 | 13.83 → 11.26 | +18.6% | 52.5 → 5.1 |
| English · 3 s picker | 100 | 2 | 3.51 → 0.84 | 9.71 → 7.89 | 10.57 → 10.06 | +4.8% | 49.5 → 5.8 |
| Russian · 3 s picker | 40 | 2 | 12.68 → 6.48 | 20.71 → 13.23 | 21.65 → 15.65 | +27.7% | 119.0 → 11.8 |
| Russian · 3 s picker | 1000 | 4 | 0.16 → 0.11 | 5.92 → 6.21 | 7.06 → 7.71 | -9.2% | 122.7 → 9.4 |

### Windows RTX 4090

| Recording and action | Mbit/s | Pairs | First (s) | All text (s) | With speakers (s) | Time saved | First search (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian · 3 s picker | 100 | 4 | 4.11 → 1.60 | 5.51 → 2.72 | 5.52 → 3.96 | +28.3% | 96.7 → 6.3 |
| Russian · immediate drop | 100 | 4 | 7.12 → 4.66 | 8.53 → 6.01 | 8.56 → 7.04 | +17.7% | 96.3 → 8.1 |
| English · 3 s picker | 100 | 2 | 3.83 → 1.36 | 5.29 → 2.45 | 5.35 → 3.82 | +28.6% | 91.3 → 7.7 |
| Russian · 3 s picker | 40 | 2 | 13.18 → 7.66 | 14.76 → 8.95 | 14.81 → 13.49 | +8.9% | 96.0 → 6.0 |
| Russian · 3 s picker | 1000 | 4 | 0.13 → 0.09 | 1.35 → 1.30 | 1.35 → 1.30 | +3.3% | 95.7 → 6.4 |

## Saved models after a reload

These runs made zero model requests. The Mbit/s column identifies the preceding first run. Changing that limit cannot directly affect a run that reads all its weights locally. To reduce the influence of other jobs, the first table pools the ten comparable Russian picker runs per build and machine across all three limits. The breakdown follows, including runs where the new build was slower.

| Russian · 3 s picker | First (s) | All text (s) | With speakers (s) | First search (ms) |
| --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | 0.11 → 0.24 | 6.73 → 6.87 | 7.87 → 8.00 | 112.35 → 7.80 |
| Windows RTX 4090 | 0.17 → 0.17 | 1.45 → 1.35 | 1.48 → 1.37 | 94.05 → 5.95 |

### MacBook Pro M4 Pro

| Recording and action | Mbit/s | Pairs | First (s) | All text (s) | With speakers (s) | Time saved | First search (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian · 3 s picker | 100 | 4 | 0.18 → 0.35 | 6.73 → 6.58 | 7.65 → 7.46 | +2.4% | 86.6 → 6.7 |
| Russian · immediate drop | 100 | 4 | 0.42 → 0.45 | 6.99 → 6.88 | 7.87 → 7.87 | +0.0% | 54.5 → 3.2 |
| English · 3 s picker | 100 | 2 | 0.14 → 0.14 | 8.09 → 6.75 | 9.24 → 8.12 | +12.1% | 48.9 → 6.0 |
| Russian · 3 s picker | 40 | 2 | 0.19 → 0.28 | 6.17 → 7.54 | 6.90 → 8.53 | -23.6% | 123.8 → 8.9 |
| Russian · 3 s picker | 1000 | 4 | 0.11 → 0.09 | 6.87 → 7.42 | 8.43 → 8.62 | -2.3% | 124.2 → 8.5 |

### Windows RTX 4090

| Recording and action | Mbit/s | Pairs | First (s) | All text (s) | With speakers (s) | Time saved | First search (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian · 3 s picker | 100 | 4 | 0.19 → 0.17 | 1.45 → 1.38 | 1.52 → 1.43 | +5.9% | 95.5 → 7.7 |
| Russian · immediate drop | 100 | 4 | 1.15 → 1.05 | 2.54 → 2.45 | 2.62 → 2.55 | +2.5% | 92.2 → 7.7 |
| English · 3 s picker | 100 | 2 | 0.13 → 0.12 | 1.39 → 1.32 | 1.45 → 1.34 | +7.2% | 52.4 → 4.8 |
| Russian · 3 s picker | 40 | 2 | 0.15 → 0.17 | 1.47 → 1.36 | 1.50 → 1.38 | +8.4% | 92.0 → 5.8 |
| Russian · 3 s picker | 1000 | 4 | 0.15 → 0.16 | 1.44 → 1.33 | 1.45 → 1.34 | +8.1% | 92.7 → 6.0 |

## Recording and checks

We used Chrome 159.0.8154.110 on a 12-core MacBook Pro M4 Pro with 24 GB of memory and macOS 27.2.1 and Chrome 158.0.8127.36 on Windows 11 Pro with an i7-11700KF, 32 GB of memory and an RTX 4090 running driver 581.29. The same two local builds ran on both machines. Each pair alternated the order of the builds. Each build used a fresh context for the first run, then reloaded in the same context for the saved run. The tables show medians, with each stage calculated separately. The Mac also ran other compute-intensive jobs. In particular, small differences between saved runs can be smaller than the variation within a build.

The server read pinned files from disk, sharing an aggregate bandwidth limit across connections that could accept data. This test includes application scheduling, decompression, checksum verification, browser storage, decoding and model work. It does not measure external DNS, TLS, redirects or server availability. The [benchmark runner](../scripts/benchmark-startup.mjs) uses the real Opus decoder, WebGPU recognizer, speaker models, browser UI and query encoder. It observes document updates, which can precede the next display refresh. The speed multiplier in the app still counts only active speech model time.

Each recording had identical text, paragraph start times and visible speaker assignments across both builds, both machines and both cache states. The digest covers each paragraph’s machine-readable timestamp, text and speaker number where shown. This checks equivalence on these examples. It is not a word error rate test.

| One-hour input | Paragraphs | Speakers | First query | Match |
| --- | ---: | ---: | --- | --- |
| [Russian · White Nights](../tests/fixtures/white-nights-ru.opus) | 277 | 1 | девочка осталась сиротой | 57:56 |
| [English](../web/example-en.opus) | 274 | 2 | crying girl | 12:38 |

## What changed

- The app starts all missing requests together. It briefly gives speech more bandwidth when that improves throughput. If the link stalls or the measured benefit disappears, the remaining readers resume. A query immediately releases the background search reader. [Download policy](benchmarks.md#parallel-model-downloads)
- The SDK decompresses incoming speech bytes as they arrive and verifies both digests before handing off the model. Speech and speaker workers compile fixed WebGPU programs during transfer. On devices reporting at least 8 GB of memory a single waiting worker can use its own verified copy while a separate client saves the file.
- The audio queue expands only after GPU initialization succeeds. Speaker analysis uses the same decoded samples as transcription. The app keeps recording and transcript data local.
- With saved search weights, a visible WebGPU session starts indexing after eight paragraphs. The worker handles up to 24 paragraphs at a time and limits speculative work to 512. A query uses the existing index and covers all remaining text. A fresh built-in sample retains on-demand search downloads.

<details>
<summary>Local builds and input SHA-256 values</summary>

Both machines used the same WebAssembly and worker files. The benchmark builds used Rust 1.100.1, Node 24.16.0 and the repository lockfiles. CI rebuilds the published app on Linux, so generated bindings and binary digests can differ.

| File | SHA-256 |
| --- | --- |
| Russian Opus | <code>c2f3c2c7c55009a0c1f01af09a2249c90385a017c675a73637bda60c5f9bf15b</code> |
| English Opus | <code>568fa0866d6d2ba24a9a27ca7b8b80f51b4dc1a8a4ce04ab6e3b20537f3378c0</code> |
| Baseline WASM | <code>77df06c50d79a197c98ffffa17207a5a0301f75d92c46c2030aa9abeda8a91b2</code> |
| Candidate WASM | <code>d360b3b004b44ac0e52aac87c98300d79710468f8f321f075428b568c3b29473</code> |
| Baseline worker | <code>b6e958f679611994814a4dd9a6aea4208c6e6cb45d44abc68a95302935739e74</code> |
| Candidate worker | <code>f87c56417952f53a9a89795c6d260e7780799eecdd2009fe64e1812a91097e3e</code> |

The [speech catalog](../native/tinyasr_cuda/checkpoint.json), [speaker manifest](../web/voice-models.js) and [search manifest](../web/search-models.js) identify the files measured here. This study predates the separate [Improve word tables](ranking/). See the [current cold download totals](benchmarks.md#parallel-model-downloads).

</details>
