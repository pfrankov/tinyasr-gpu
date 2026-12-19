# Streaming speed and long-recording accuracy

Measured against [63a552c](https://github.com/pfrankov/tinyasr-gpu/commit/63a552c58f1c13c82a405f557903b12fdbe02f42) on December 18–19, 2026 UTC. The checkpoints and numerical precision of the recognizer stayed fixed. [Run these comparisons](reproduce.md) or open the [benchmark index](../benchmarks.md).

- **Native CUDA streaming** gained 9.7–17.2% in the final comparison on an RTX 4090. Every tested packet and transcript matched.
- **Long recordings** in Russian and Ukrainian had fewer word and character errors in aggregate. On a further 17 hours, Russian word accuracy barely changed and Ukrainian improved on all four recordings. English, German and French kept their original pause detection.
- **Slow file reads** can overlap in the browser. A stalled read can no longer block an entire first screen of ready text. [Browser timings](#browser-input-and-batching) separate storage delays from model work.

## CUDA streaming

The Windows desktop has a Core i7-11700KF and an RTX 4090. Native CUDA ran under WSL2. Chrome ran on Windows. The [RTX 3090 reference](../../native/docs/benchmark.md#nvidia-cuda) is an earlier offline run. We had no 3090 available for a new paired comparison. See the [hardware, toolchain and source hashes](cuda-environment.json).

**A full hour through the CLI took 43.05 → 37.02 seconds.** We ran the same Russian WAV three times per version in AB, BA, AB order, with a fresh process each time. The median rate rose from 83.6× to 97.2×. The timer includes reading 20 ms blocks, assembling 320 ms updates, flushing the final words and writing the JSONL. Including setup, the median reported total was 44.54 → 38.48 s. All six outputs were byte-identical, including the input clock for 9,878 emissions. See the [individual CLI measurements](cuda-hour.csv).

### In-memory stream comparison

Each row uses nine warm passes of 320 updates per lane. Each lane gets 102.5375 s of distinct, offset 16 kHz input from the Russian hour. Updates are 320 ms of speech. The timer includes input buffering, device copies, encoder, decoding, text construction, final flush and synchronization. File conversion, model setup, graph capture, validation and scoring are outside the timed pass. Throughput sums all lanes and divides by median elapsed seconds. RTF is the reciprocal.

| Streams | Audio seconds per second, 0.3.1 → 0.3.2 | Gain | RTF | First text, ms | Update p50, ms | p95, ms | p99, ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 94.6 → 110.0 | +16.4% | .01058 → .00909 | 16.64 → 14.38 | 3.33 → 2.87 | 3.64 → 3.00 | 4.07 → 3.28 |
| 8 | 686.8 → 804.9 | +17.2% | .00146 → .00124 | 14.72 → 12.61 | 3.68 → 3.13 | 3.89 → 3.64 | 4.50 → 3.81 |
| 32 | 2,463.9 → 2,834.9 | +15.1% | .000406 → .000353 | 8.34 → 7.25 | 4.10 → 3.55 | 4.63 → 3.82 | 4.90 → 4.10 |
| 128 | 6,250.2 → 6,857.7 | +9.7% | .000160 → .000146 | 13.34 → 12.26 | 6.43 → 5.87 | 6.88 → 6.24 | 7.40 → 6.73 |

**First text** is the median processing time to the first nonblank text in any lane, with PCM already in RAM. A real microphone must first supply 7,320 samples (457.5 ms) and the speaker has to speak. The update percentiles pool 2,880 pushes per size. They exclude the end-of-stream flush. [Run times, first text percentiles, repeat order and digests](cuda-stream.csv) include two additional comparisons. Reversing execution order still gave gains of 21.1%, 16.8%, 13.7% and 10.4% in ascending lane count.

### Time and memory by stage

Median milliseconds per update from a separate 100-update pass. Host clocks measure input validation and buffering, then text assembly and packet carry. CUDA events bracket the copies, the encoder graph and the decoder including token readback, synchronization and host dispatch gaps. These spans can overlap. Summing their medians will not reproduce wall time.

| Streams | Input | Upload | Encoder | Decode and readback | Output | GPU busy | Peak allocated MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | .013 → .013 | .062 → .055 | 2.531 → 2.532 | .721 → .275 | .012 → .011 | 91.4% → 92.8% | 172.1 → 172.1 |
| 8 | .026 → .029 | .073 → .083 | 2.794 → 2.782 | .798 → .283 | .017 → .019 | 91.3% → 90.1% | 198.3 → 198.3 |
| 32 | .084 → .079 | .133 → .158 | 3.104 → 3.075 | .794 → .302 | .040 → .043 | 89.2% → 89.7% | 237.8 → 237.8 |
| 128 | .406 → .400 | .366 → .365 | 4.696 → 4.658 | .892 → .359 | .139 → .140 | 84.7% → 84.3% | 344.7 → 344.7 |

NVML samples whole-device utilization roughly every 100 ms. WSL did not expose per-process VRAM in these runs. The memory column is PyTorch's peak allocated tensor memory. Post-pass allocation stayed constant across nine repeats for each size. The encoder remains the largest stage.

### What changed

1. The streaming transducer now uses the existing fused Triton operations for token and duration selection, prediction history and state updates. A finished lane retains its frame overshoot while other lanes advance. In two orders this change alone improved throughput by about 7.6–15.2%.
2. Each CUDA graph replay returns tokens and completion in one transfer. Compared with fusion alone, the two matched seven-pass series gained a further 0.1–1.7%. The smaller and more consistent signal is one fewer stream synchronization per replay.

On eight streams, 32 warmed replays gave 32 graph launches on both builds. Nsight Systems reported **64 → 32** stream synchronizations. The decoder graph had **403 → 76** kernel nodes per replay, including two nodes for packing. The encoder stayed at 1,477. The node counts come from captured graph dumps. The trace exposed API calls only. Nsight Compute returned `ERR_NVGPUCTRPERM`, so no hardware-counter, occupancy or per-kernel duration claim is made.

### Recognition checks

| Russian FLEURS | Files | WER, both versions | CER, both versions |
| --- | ---: | ---: | ---: |
| Streaming dev | 356 | 8.306% | 2.640% |
| Streaming test | 775 | 8.745% | 2.422% |
| Offline dev | 356 | 5.845% | 2.126% |
| Offline test | 775 | 6.309% | 2.186% |

The single-stream [scoring passes](cuda-quality.csv) had identical per-file text and per-packet token digests, including blanks. At 1, 8, 32 and 128 lanes we also compared emitted text across the timed passes and token digests from the instrumented probes. A forced five-replay case held one lane three frames past the boundary while the other emitted 40 tokens. Reset, channel reversal and irregular packet sizes preserved the output.

The [offline protocol](cuda-files.csv) reproduced the same output bytes across both 4090 builds for FLEURS and the 193-file Balalaika runs. File throughput varied between sessions. We only attribute the measured speedup to streaming. CUDA here is Russian greedy decoding. Beam 4 and dictionary tests below use the Rust recognizer.

### Scheduling experiments

The native file runner already sorts by length within a bounded window and caps padded work. The browser already bounds outstanding PCM, grows GPU batches and recombines ordered outputs. The repository has no multi-tenant task server. We measured the existing interfaces.

- [Offline graph sweep](cuda-graphs.csv). Eight, 16, 32 and 64 steps produced no consistent winner on both short and long audio. For example, 256 active lanes on long clips took 5.39, 5.43, 5.67 and 5.60 ms respectively. The default stays at 16.
- [Isolated recognition groups](cuda-groups.csv). Dedicated widths increased peak allocation from 1,007 to 1,268 MiB at the largest group. A shared narrow graph sped up groups of eight by 5.5% across two orders, but one-clip p99 went from 34.5 to 48.3 ms and 128-clip throughput fell 3.6%. Neither policy ships. These are preloaded groups passed to `recognize`. The normal 768-clip ordering window can pack them differently. Padding is estimated from the sorted groups, with no change across decoder widths.
- At each fixed size of 1, 8, 32, 128 and 256 clips, the final package and control returned identical ordered FLEURS dev output. Changing the grouping itself can change individual words. We did not simulate a production request queue, forced VRAM exhaustion or multi-user fairness.

## Browser accuracy

Rust already cuts between 10.08 and 16 seconds at a low-energy point, leaving at least two seconds for the final window. The energy window now spans 200 ms for Russian and Ukrainian. It remains 120 ms for other languages. The opening and closing times are shared between consecutive windows. Files, edited movie timelines and live speech use the same decision. A live draft can change until 18 seconds of input make the next cut stable.

The [initial eight recordings](inputs.csv) are continuous 16 kHz float WAVs totaling 11 h 40 min. Each contains one FLEURS split joined in filename order without inserted silence. Each cut can fall inside a sentence. This tests continuous processing with frequent speaker changes. A real meeting has different acoustics. Recognition ran on a MacBook Pro with M4 Pro, Chrome 159 and WebGPU. The English, French and German controls used the same language and weights before and after.

| Language and split | Reference words | WER | CER | Edits near model cuts | Edits near source joins |
| --- | ---: | ---: | ---: | ---: | ---: |
| Russian dev | 6,501 | 6.753% → 6.614% | 2.650% → 2.587% | 149 → 153 | 133 → 126 |
| Russian test | 15,105 | 6.687% → 6.521% | 2.321% → 2.243% | 410 → 394 | 394 → 379 |
| Ukrainian dev | 5,900 | 8.814% → 8.068% | 3.696% → 3.089% | 185 → 142 | 185 → 174 |
| Ukrainian test | 14,373 | 8.231% → 8.029% | 3.257% → 3.090% | 499 → 428 | 465 → 459 |
| English dev | 8,323 | 11.174% unchanged | 5.526% unchanged | 281 | 277 |
| English test | 14,573 | 10.128% unchanged | 5.197% unchanged | 515 | 472 |
| German dev | 7,410 | 8.839% unchanged | 2.921% unchanged | 186 | 173 |
| French dev | 7,021 | 8.816% unchanged | 3.844% unchanged | 140 | 174 |

We align all words once. The last two columns count edit operations within three words on either side of a recognition cut (hypothesis positions) or of an original clip join (reference positions). These are diagnostics without human word timestamps. The number and placement of cuts can change. Russian test insertions fell from 89 to 67 while deletions rose from 157 to 167. The 95% paired block intervals for test WER changes include zero in both languages. The results support a modest improvement on this material. They do not guarantee better accuracy on every file. [Full counts and intervals](quality.csv) include individual splits, the dictionary, and beam width 4.

The Russian test recording improved from 1,010 to 985 word errors with beam 1 and from 1,016 to 981 with beam 4. A 48-entry dictionary gave the same counts at both widths. Scoring the Russian clips **individually** changed 385 → 387 errors on dev and 946 → 931 on test. These different inputs explain why absolute rates vary from the [individual clip study](../recognition.md).

We screened 80, 120, 200 and 320 ms on Russian dev and compared the promising widths on the other languages. A global 200 ms setting increased English test word errors from 1,476 to 1,488 and French dev errors from 619 to 641. At 320 ms the Russian test CER increased to 2.414%. The test results therefore informed the final choice of languages and width. A later cut on equal power, extra weight for late cuts and a silence floor showed inconsistent tradeoffs. All were excluded. No external VAD, extra inference pass or new runtime dependency was needed.

### Additional recordings with unchanged settings

With the choice fixed at 200 ms for Russian and Ukrainian, we compared the same builds on another **17 h 05 min** of speech. The [extra inputs](reproduce.md#check-the-chosen-window-on-additional-recordings) use all 5,372 clips from the two FLEURS training splits, grouped into four long WAVs per language. Neither filenames nor normalized sentences overlapped the earlier dev and test sets for their language. We used these clips only for evaluation. The original model training data may have included them.

| Language | Reference words | WER | CER | Edits near model cuts | Edits near source joins |
| --- | ---: | ---: | ---: | ---: | ---: |
| Russian | 48,904 | 8.163% → 8.151% | 3.380% → 3.252% | 1,551 → 1,528 | 1,295 → 1,310 |
| Ukrainian | 51,933 | 7.157% → 6.990% | 2.509% → 2.433% | 1,379 → 1,353 | 1,249 → 1,254 |

The Russian recordings had 3 more, 13 fewer, 22 more and 18 fewer word errors. The net change was only six fewer word errors and 376 fewer character errors. Ukrainian had 87 fewer word errors, including 68 fewer deletions. On these inputs fewer edits occurred close to the model cuts and slightly more occurred near the original file joins.

The 95% paired intervals for the aggregate changes in percentage points include zero. Russian WER ranged from −0.292 to +0.269 and CER from −0.395 to +0.132. Ukrainian WER ranged from −0.338 to +0.004 and CER from −0.223 to +0.053. See the [per-recording results](quality.csv) and [resampling method](reproduce.md#continuous-accuracy).

## Browser input and batching

The browser app and the standalone SDK share these changes. The measurements below use the SDK's waveform path, WebGPU, word scores and a warm speech model. They time recognition and input, excluding the separate speaker and search jobs. The file picker, model downloads and test warm-up are outside both clocks. See [paired measurements](browser.csv) and [exact timing definitions](reproduce.md#browser-queue).

### Ordinary files

Medians are in milliseconds. The model column covers measured ASR compute. Elapsed time includes reading, decoding, feature extraction and the final SDK result. The paired change column reports the median fraction of time saved within each pair. The absolute medians can move in a different direction from the median of paired changes.

| Device | Recording | Pairs | Elapsed ms | ASR compute ms | Paired time saved |
| --- | --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian WAV, 2 h 30 min | 5 | 10,031 → 9,564 | 8,987 → 8,972 | +3.6% |
| MacBook Pro M4 Pro | Ukrainian WAV, 2 h 16 min | 4 | 8,632 → 8,622 | 8,044 → 8,244 | -0.1% |
| MacBook Pro M4 Pro | Russian Opus, 1 h | 7 | 4,347 → 4,246 | 4,162 → 4,064 | -2.2% |
| MacBook Pro M4 Pro | English Opus, 1 h | 7 | 4,598 → 4,340 | 4,344 → 4,182 | +14.4% |
| Windows RTX 4090 | Russian WAV, 2 h 30 min | 7 | 2,181 → 2,004 | 1,330 → 1,372 | +8.1% |
| Windows RTX 4090 | Russian Opus, 1 h | 7 | 1,139 → 1,072 | 581 → 607 | +6.0% |
| Windows RTX 4090 | English Opus, 1 h | 7 | 1,074 → 1,091 | 549 → 548 | -1.1% |

On the Windows desktop both Russian inputs finished sooner in all seven pairs even though ASR compute took longer. The English hour finished slightly later in all seven pairs. The two one-hour Opus examples varied with device and run order. The Mac was shared with other work, so small timing differences on that host remain inconclusive.

### Delayed input

We replayed the same five minutes of real speech from a local PCM16 WAV with controlled delays after the first 2 MiB. These timings measure the response to storage stalls. The seconds of audio per second of pure recognition can fall when shorter groups improve elapsed time.

| Device | 300 s WAV | Elapsed ms | ASR compute ms | Second paragraph ms | Faster pairs |
| --- | --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | No added delay | 517 → 513 | 495 → 485 | 230 → 226 | 5/9 |
| MacBook Pro M4 Pro | One 400 ms stall | 942 → 992 | 431 → 561 | 640 → 280 | 5/9 |
| MacBook Pro M4 Pro | 45 ms per request | 1,070 → 710 | 374 → 363 | 409 → 315 | 9/9 |
| MacBook Pro M4 Pro | Shared bandwidth | 999 → 1,172 | 452 → 748 | 378 → 396 | 5/9 |
| MacBook Pro M4 Pro | Latency and bandwidth | 1,151 → 922 | 642 → 492 | 452 → 395 | 9/9 |
| Windows RTX 4090 | No added delay | 126 → 130 | 108 → 112 | 77 → 79 | 0/9 |
| Windows RTX 4090 | One 400 ms stall | 533 → 532 | 109 → 109 | 484 → 176 | 6/9 |
| Windows RTX 4090 | 45 ms per request | 1,016 → 609 | 133 → 168 | 304 → 251 | 9/9 |
| Windows RTX 4090 | Shared bandwidth | 999 → 844 | 209 → 246 | 320 → 303 | 9/9 |
| Windows RTX 4090 | Latency and bandwidth | 959 → 706 | 143 → 125 | 298 → 258 | 9/9 |

The second paragraph can now appear while the read is still blocked. In a separate gate test, the same file paused twice. The reader withheld bytes at 2 MiB until the second paragraph and at 5 MiB until the tenth. On both devices the complete transcript, scores and timestamps matched an uninterrupted run. A 135-second check also showed speech and speaker analysis starting after at most 1 MiB, with exactly 4,320,044 bytes read once and individual reads limited to 512 KiB.

### Which changes helped

- **Read scheduling.** A dedicated reader begins fetching the next range during decoding. After the first text and an observed read of 8 ms or more, two adjacent Blob reads may run together. A speculative read cannot occupy a third slot or block an unrelated seek. Movies retain their own bounded packet reader.
- **GPU batches.** While a nonempty group is waiting for more features, a 100 ms gap can release the first screen. Later groups allow a 250 ms gap. The elapsed wait budget is one second, subject to browser scheduling. These limits apply to the packet-worker path. If the producer cannot refill a batch during inference, the following batch is capped at 72 windows or the smaller device limit. Once enough features accumulate, the normal device width is available again.
- **Pause detection.** Four independent 20 ms blocks are accumulated together, preserving the scalar order within each. The median for 280 overlapping probes on the M4 Pro fell from 36.1 to 22.7 ms with the same 200 ms detector. All [3,761 cut lengths](cuts.csv) matched the scalar implementation across the eight joined WAVs and both examples. This comparison isolates arithmetic from the deliberate language calibration.
- **Live drafts.** A phrase already fitting one model window goes directly to feature extraction. A [one-minute replay](drafts.csv) produced the same 118 preview updates and 123 feature windows. Boundary calls fell from 143 to 24 and PCM sent just for those calls from 95.9 to 25.0 MiB. Median input and feature time went from 274 to 261.5 ms across 11 pairs. This diagnostic omits neural inference and playback.
- **Rejected alternatives.** Splitting feature computation between the packet decoder and feature worker slowed long WAV processing by up to 35%. On the 4090, capping a short supply at 32 windows cut wall time but raised measured compute on the long WAV from 1,325 to 1,650 ms. A 24 ms stall threshold repeatedly dispatched tiny groups. Increasing individual reads to 1 MiB would also break the existing read bound. None of these changes shipped.

### Reading the data

The browser CSV includes intermediate comparisons. `full` and `full-input` compare the complete selected build to the baseline. `input` isolates the scheduling prototype with equal Russian cuts, and `early-only-limit` predates the later stall deadline. Series beginning with `batch-` vary the refill condition and cap. For example, `batch-100-72` caps at 72 if fewer than 100% of the previous target are ready. Low single-digit first numbers vary the growth multiplier instead. `energy-` rows isolate alternate implementations of the energy measurement. The same-build control estimates ordinary browser variation.

The [review checks](../recognition.md#word-review-results) cover the dictionary and user corrections. A single click still seeks immediately. Keeping the clicked word in place allows a second click to open the editor. We also checked the CPU path, GPU loss and recovery, live microphone input with a file-backed device, speaker ordering, cancellation, and MP4/MOV playback and export.
