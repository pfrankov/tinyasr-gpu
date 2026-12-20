# Browser performance on one-hour recordings

December 18, 2026 · [Open the app](https://pfrankov.github.io/tinyasr-gpu/) · [Time to readable text](#time-to-readable-text-in-instant-voice-to-text) · [Speaker labels](#time-to-speaker-labels-after-the-full-text) · [Peak rates](#peak-speed-for-speech-alone) · [Search](#unified-search) · [Repeat the tests](benchmarks.md)

Raw data · [SDK calls](web-runs.csv) · [App sessions](web-ui.csv) · [Warm queries](web-search.csv) · [First queries](web-search-start.csv)

These timings cover the [measured build](https://github.com/pfrankov/tinyasr-gpu/tree/6105731e490de83083e95faae62f365ab94be8bc). See [parallel model downloads](benchmarks.md#parallel-model-downloads) for the file gesture and [file startup measurements](startup.md) for the subsequent comparison through speaker labels and the first search.

## Speech and speakers together

Each arrow goes from the [previous build](https://github.com/pfrankov/tinyasr-gpu/commit/02712be94dae950642e613db5ec4850c2ddc909d) to the optimized build. The intervening commit changed documentation only. Times start at the SDK call after a short warm-up. This section shows medians of five WebGPU calls per build. The first three times measure the arrival of nonempty text events. Full text can be read or exported while speaker analysis finishes. The final duration includes speaker grouping. The percentage shows the time saved on the full call.

These results used the original one-hour readings of *White Nights* in [Russian](../tests/fixtures/white-nights-ru.opus) and [English](../web/example-en.opus). The current Russian example uses another book. The MP4 uses the English sample encoded as 48 kHz AAC, interleaved with video. Its timings include preparing a playable WAV.

### MacBook Pro M4 Pro

| One-hour recording | First phrase, ms | 7 phrases, ms | 20 phrases, ms | Full text, s | With speakers, s | Time saved |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian Opus | 49 → 49 | 274 → 195 | 1,827 → 518 | 4.553 → 3.695 | 5.370 → 4.293 | 20% |
| English Opus | 43 → 44 | 240 → 182 | 1,802 → 528 | 4.552 → 3.681 | 5.404 → 4.335 | 20% |
| English MP4 | 55 → 59 | 263 → 204 | 2,240 → 547 | 4.907 → 4.039 | 5.489 → 4.450 | 19% |

### Windows RTX 4090

| One-hour recording | First phrase, ms | 7 phrases, ms | 20 phrases, ms | Full text, s | With speakers, s | Time saved |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian Opus | 79 → 82 | 123 → 116 | 764 → 244 | 1.472 → 1.232 | 1.595 → 1.232 | 23% |
| English Opus | 64 → 73 | 97 → 100 | 751 → 241 | 1.434 → 1.222 | 1.434 → 1.222 | 15% |
| English MP4 | 94 → 97 | 189 → 147 | 1,633 → 409 | 3.856 → 2.831 | 3.856 → 2.844 | 26% |

## Time to speaker labels after the full text

On WebGPU the first speaker batch finishes while the rest of the recording is still decoding. The last column measures the wait between the full transcript and the final speaker labels. It uses the median of the differences within individual calls. Event delivery and the SDK timer have slightly different starting points, so differences under a millisecond are reported together.

| Device | Sample | First voice batch, ms | Playable WAV, ms | After full text, ms |
| --- | --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian Opus | 41 → 38 | — | 891 → 579 |
| MacBook Pro M4 Pro | English Opus | 41 → 39 | — | 897 → 659 |
| MacBook Pro M4 Pro | English MP4 | 68 → 57 | 2,736 → 2,030 | 579 → 451 |
| Windows RTX 4090 | Russian Opus | 61 → 52 | — | 93 → <1 |
| Windows RTX 4090 | English Opus | 60 → 53 | — | <1 → <1 |
| Windows RTX 4090 | English MP4 | 97 → 80 | 3,675 → 2,708 | <1 → 14 |

For both Opus recordings on Windows the median extra wait for speaker labels was under a millisecond. On the Mac, the text became available roughly 0.6 seconds before speaker labels. Users can read, search and export during that interval. The Windows MP4 shows a different limit. The browser took 2.71 seconds to make the playback track available, close to the 2.84 seconds for the entire call. Both Opus examples use the original audio for playback.

## CPU without WebGPU

These browser runs used the Russian Opus recording, six speech workers and two speaker workers. Both models stayed on the CPU. The time to the first few phrases includes starting additional speech workers. Each cell shows a median of two calls per build.

| Machine | First phrase, ms | 7 phrases, ms | 20 phrases, ms | With speakers, s | Time saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | 662 → 612 | 1,649 → 1,158 | 4,514 → 3,417 | 45.789 → 41.841 | 9% |
| Windows RTX 4090 | 1,288 → 1,259 | 2,902 → 2,299 | 7,268 → 5,773 | 68.558 → 53.372 | 22% |

## Model time and complete SDK calls

The app's multiplier divides audio duration by the time the speech model was running. File reads, audio preparation, model setup and speaker-only work stay outside that timer. Two models can use the same GPU simultaneously, so their measured times overlap. Adding the two columns would count shared time twice. For example, on the Windows MP4 the full call finished earlier despite a small increase in speech model time. Overlapping file reads and decoding saved more time than the model lost.

### MacBook Pro M4 Pro

| Backend | Input | Voices | Speech model, s | Model rate | Voice analysis, s | Full call, s | Best full call, s |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| WebGPU | Russian Opus | Off | 3.750 → 3.147 | 1,144× | — | 3.893 → 3.167 | 3.105 |
| WebGPU | English Opus | Off | 3.643 → 3.182 | 1,131× | — | 3.816 → 3.204 | 3.093 |
| WebGPU | Russian Opus | On | 4.494 → 3.670 | 981× | 5.317 → 4.246 | 5.370 → 4.293 | 4.253 |
| WebGPU | English Opus | On | 4.451 → 3.655 | 985× | 5.349 → 4.288 | 5.404 → 4.335 | 4.325 |
| WebGPU | English MP4 | On | 4.388 → 3.951 | 911× | 5.294 → 4.330 | 5.489 → 4.450 | 4.281 |
| CPU | Russian Opus | Off | 39.203 → 37.748 | 95× | — | 39.404 → 37.781 | 34.703 |
| CPU | Russian Opus | On | 45.753 → 41.809 | 86× | 34.600 → 34.629 | 45.789 → 41.841 | 41.296 |

### Windows RTX 4090

| Backend | Input | Voices | Speech model, s | Model rate | Voice analysis, s | Full call, s | Best full call, s |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| WebGPU | Russian Opus | Off | 0.633 → 0.597 | 6,034× | — | 1.223 → 1.152 | 1.076 |
| WebGPU | English Opus | Off | 0.581 → 0.557 | 6,457× | — | 1.212 → 1.101 | 1.064 |
| WebGPU | Russian Opus | On | 0.890 → 0.853 | 4,222× | 1.268 → 1.074 | 1.595 → 1.232 | 1.224 |
| WebGPU | English Opus | On | 0.798 → 0.802 | 4,489× | 1.202 → 1.016 | 1.434 → 1.222 | 1.214 |
| WebGPU | English MP4 | On | 0.650 → 0.681 | 5,284× | 1.127 → 0.950 | 3.856 → 2.844 | 2.805 |
| CPU | Russian Opus | Off | 62.947 → 48.953 | 74× | — | 63.236 → 49.043 | 48.938 |
| CPU | Russian Opus | On | 68.469 → 53.286 | 68× | 60.551 → 43.630 | 68.558 → 53.372 | 53.335 |

## Peak speed for speech alone

The browser peaks in the [README](../README.md#benchmarks) come from these speech-only runs. The README reports WebGPU model time and CPU full-call time after warm-up. The table below shows both rates for the optimized build.

| Device | Backend | Sample | Runs | Median model rate | Peak model rate | Median full rate | Peak full rate |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | WebGPU | English | 5 | 1,131× | 1,181× | 1,124× | 1,164× |
| MacBook Pro M4 Pro | WebGPU | Russian | 5 | 1,144× | 1,178× | 1,137× | 1,159× |
| MacBook Pro M4 Pro | CPU | Russian | 2 | 95× | 104× | 95× | 104× |
| Windows RTX 4090 | WebGPU | English | 5 | 6,457× | 6,609× | 3,271× | 3,383× |
| Windows RTX 4090 | WebGPU | Russian | 5 | 6,034× | 6,086× | 3,126× | 3,345× |
| Windows RTX 4090 | CPU | Russian | 2 | 74× | 74× | 73× | 74× |

## Time to readable text in Instant Voice to Text

The standalone file was opened with verified local models and the network disconnected. A fresh page had to start its workers and initialize the device. For the repeat, the same page opened the sample again using **New file**. A DOM observer measured when each row appeared. A screen refresh may follow the update. Each comparison below uses medians of three runs. The first table shows milliseconds from the click without a deliberate pause beforehand.

| Device | Sample | Fresh page, first row | Fresh page, 20 rows | Repeat, first row | Repeat, 7 rows | Repeat, 20 rows |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian | 903 → 271 | 2,800 → 743 | 59 → 57 | 249 → 200 | 1,837 → 532 |
| MacBook Pro M4 Pro | English | 896 → 262 | 2,651 → 715 | 54 → 50 | 230 → 186 | 1,858 → 496 |
| Windows RTX 4090 | Russian | 1,778 → 926 | 2,479 → 1,689 | 87 → 87 | 130 → 121 | 767 → 250 |
| Windows RTX 4090 | English | 1,715 → 925 | 2,430 → 1,657 | 71 → 73 | 104 → 101 | 764 → 243 |

### From click to completion

These timings cover the same no-delay runs, in seconds. Full text marks when **New file** became available. The last step includes the final speaker labels.

| Device | Sample | Fresh page, full text | Fresh page, speakers ready | Repeat, full text | Repeat, speakers ready |
| --- | --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian | 5.436 → 4.029 | 6.190 → 4.465 | 4.378 → 3.697 | 5.379 → 4.224 |
| MacBook Pro M4 Pro | English | 5.406 → 4.141 | 6.427 → 4.644 | 4.849 → 4.190 | 5.859 → 4.793 |
| Windows RTX 4090 | Russian | 3.139 → 2.568 | 3.293 → 2.820 | 1.483 → 1.267 | 1.623 → 1.268 |
| Windows RTX 4090 | English | 3.076 → 2.546 | 3.240 → 2.779 | 1.464 → 1.264 | 1.482 → 1.276 |

### Preparing saved weights before a click

In a separate series, both versions received 1.5 seconds of focus on the example before the click. The optimized app used that interval to verify locally saved weights and start workers. This simulates time spent choosing a file. The focus interval is reported separately and belongs in the total time from first intent. It is never added to the model rate.

| Device | Sample | Focus before click, ms | Click to first row, ms | Click to 20 rows, ms | Click to finished labels, s |
| --- | --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian | 1,541 → 1,536 | 905 → 93 | 2,620 → 508 | 6.175 → 4.352 |
| MacBook Pro M4 Pro | English | 1,537 → 1,534 | 898 → 88 | 2,545 → 501 | 6.306 → 4.323 |
| Windows RTX 4090 | Russian | 1,552 → 1,543 | 1,737 → 129 | 2,444 → 289 | 3.230 → 1.360 |
| Windows RTX 4090 | English | 1,552 → 1,540 | 1,731 → 119 | 2,433 → 280 | 3.204 → 1.348 |

The [raw app measurements](web-ui.csv) also contain repeat runs with a focus delay. Across all 96 transcriptions the test compared every line with clipboard and TXT output. The Russian file produced 277 paragraphs with no speaker labels. The English file produced 274 labeled paragraphs with a reader change at 28:18. The export hashes matched across versions and devices.

## Unified search

One search field combines exact and related matches in playback order. These tests use the Russian and English examples. [Search models](../web/search-models.js) cover 66 of the 94 recording language and script options. All 94 support exact matching. Each measurement begins at the input event and ends after the answer and highlighted layout are available. The model and index were already in memory. Cold downloads, building the initial index, moving to the next match and waiting for a display refresh are separate. All times are milliseconds.

| Device | Sample | Queries per build | Median | 95th percentile |
| --- | --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian | 190 | 1.8 → 0.4 | 5.5 → 0.9 |
| MacBook Pro M4 Pro | English | 180 | 2.3 → 0.5 | 6.6 → 1.5 |
| Windows RTX 4090 | Russian | 190 | 4.8 → 0.8 | 11.2 → 2.9 |
| Windows RTX 4090 | English | 180 | 8.2 → 1.0 | 12.9 → 4.3 |

### First search with saved weights

Clearing the field stops the search worker. Each [restart](web-search-start.csv) used saved local weights, an existing transcript and a fresh worker. We pasted a paraphrase immediately on focus or gave the field 300 ms of focus before pasting. The last column measures the time from focus, including that delay. Each cell gives the median of six searches per build, in milliseconds.

| Device | Sample | Immediate paste to result | After 300 ms, paste to result | After 300 ms, focus to result |
| --- | --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian | 53.9 → 51.5 | 78.7 → 11.4 | 381.2 → 313.9 |
| MacBook Pro M4 Pro | English | 27.9 → 22.8 | 43.9 → 12.8 | 347.1 → 315.1 |
| Windows RTX 4090 | Russian | 107.8 → 85.2 | 106.2 → 6.8 | 416.4 → 317.2 |
| Windows RTX 4090 | English | 59.4 → 40.0 | 59.6 → 7.3 | 369.9 → 320.6 |

The Russian paraphrase found 57:56 and the English one found 12:38 on every restart.

### Results and limits

Both builds returned the same ordered timestamps for all [37 queries](../tests/fixtures/search.json). A target appeared for 9 of 12 positive Russian queries and 10 of 12 positive English queries. All 13 unrelated queries returned no hits. The five existing misses remain. This is a small diagnostic set used for tuning.

For the warm index, each series ran the same queries five times. We ran the control, the optimized build twice, then the control again. Pool the two series per build to reproduce the table. In the [search timings](web-search.csv), rank is the position in the sorted timings within a series. For percentile p, take the element at one-based rank ⌈p × count⌉ in the pooled sorted list. The app sent no queries or transcripts to a server.

## What changed

- The packet worker decodes ahead. The next worker builds speech features and sends the same mono samples to the voice queue. For MP4 and MOV one additional 512 KiB read of the virtual soundtrack can overlap decoding. At most four physical movie reads run at once.
- The first paragraph can arrive before the batched token decoder is ready. It then processes eight more windows and grows the batch as more audio arrives. Slow input keeps groups smaller. CPU workers take available windows, with bounded queues and results delivered in file order.
- WebGPU joins time-independent rows from different windows. Temporal operators keep each recording's boundaries. Checkpoint matrices that already have binary16 precision use packed storage. The rescaled projection and the arithmetic stay in float32.
- The [speaker pipeline](diarization.md#how-it-works-and-where-it-can-fail) packs active windows, checks per-window readback and runs bounded embedding groups with a shared readback. A power-of-two shift protects the final attention projection from slow subnormal products on x86. Softmax reverses the shift.
- Focusing search prepares a saved model and indexes existing paragraphs. Typing reuses token comparisons in a 256 KiB table. Speaker edits reuse unchanged paragraphs. With no saved model, pasting an eligible phrase starts the fixed model download immediately. When typing, the first eligible prefix starts a 120 ms delay that allows the user to cancel the download.
- The reader positions speaker names and timestamps with CSS Grid. Updating a search result no longer requires inspecting word elements across the transcript to decide where the timestamp belongs. The app changes the page layout only on entering and leaving the results view.
- The browser stores up to four verified unpacked speech packages in IndexedDB. An existing compressed cache upgrades on first use, even offline. The package shared by English, Russian and Ukrainian uses 38.3 MB for a 33.4 MB download. The app downloads no weights on page open or hover. It releases idle workers after a minute.

### Choosing the GPU kernels

An earlier instrumented trial used the Russian sample with speaker analysis. Staging encoder inputs in workgroup memory took 854 ms of speech model time on the RTX 4090 and 3,898 ms on the M4 Pro. Direct reads took 1,092 ms and 4,038 ms respectively. Those medians include eight staged and four direct runs on Windows, six staged and three direct runs on the Mac. Automatic selection sometimes chose the slower path on Windows. The final encoder uses the staged kernel without a trial. Speaker analysis still compares two equivalent recurrent kernels once on devices that support GPU timestamps. These exploratory trials are separate from the release comparison.

## Reproduction and limits

The MacBook Pro M4 Pro used Chrome 159.0.8154.110 on macOS. The Windows 11 desktop used Chrome 158.0.8127.36 on a Core i7-11700KF with an RTX 4090. See [machine details and earlier results](verification.md#test-machines). Browser GPU calls used WebGPU. Direct CUDA, Metal and Core ML measurements are listed separately in the [native report](verification.md#native-runs-on-the-one-hour-sample).

The same [benchmark runner](../scripts/benchmark.mjs) imported one SDK module on an empty page. We supplied identical model files locally and reused an instance after a 5.4-second warm-up. Each new series restarted the browser. Each WebGPU case ran twice on the control, three times on the optimized build, twice on the optimized build and three times on the control. CPU cases ran once per series in the same order. Every long call stayed in the results, including the first call that may still need the batched decoder. The model rate uses the median model time of the optimized build. The best full time is the shortest complete call on that build. All paired durations use medians.

The [SDK CSV](web-runs.csv) records the module and input hashes, each time boundary and the hashes of text, segment and word timing JSON, and speaker turns. Outputs matched the control for every paired input, backend and machine across 116 calls. A [short-sample check](../tests/catalog.mjs) returned the same text from WebGPU and CPU for all 94 language and script options. The [batch check](../tests/gpu-batch.mjs) also matched sequential WebGPU on those inputs. The six [VoxConverse recordings and their AAC versions](combined-quality.csv) also retained the previous speaker-turn hashes. Matching hashes show repeatability. They do not guarantee accurate recognition or speaker counts.

First visits can take longer. Network time depends on the connection. Cached startup, browser scheduling and competition for GPU resources all affect the time a person waits. [Running the benchmarks](benchmarks.md) gives exact commands and timing boundaries.
