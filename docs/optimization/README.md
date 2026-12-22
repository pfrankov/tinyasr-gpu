# Streaming, long files and input scheduling

[Commands and inputs](reproduce.md) · [File recognition on one RTX 4090](../demo-native.md) · [Browser verification](../verification.md)

## CUDA streaming

The Windows desktop has a Core i7-11700KF and an RTX 4090. Native CUDA ran
under WSL2. The [environment](cuda-environment.json) records the driver,
checkpoint, code hashes and exact PCM16 audio.

The [streaming CLI](cuda-hour.csv) processed one Russian hour in **37.02 s**
at the median of three runs, or **97.2×**. The timer includes 20 ms reads,
320 ms model updates, the final flush and JSONL output. Every run produced
the same output hash. The separate [batched encoder and decoder
test](../verification.md#model-only) uses this same WAV and prepares acoustic
features before starting its timer.

### In-memory stream comparison

Each [stream count](cuda-stream.csv) has nine warmed passes. Each lane
received 102.5375 seconds of offset input over 320 updates. The rate sums
all lanes and divides by median elapsed time. The first-text measurement
uses preloaded input, so it excludes waiting for a person to speak.

| Streams | Audio seconds per second | First text, ms | Update p50, ms | p95, ms | p99, ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 110.0 | 14.38 | 2.87 | 3.00 | 3.28 |
| 8 | 804.9 | 12.61 | 3.13 | 3.64 | 3.81 |
| 32 | 2,834.9 | 7.25 | 3.55 | 3.82 | 4.10 |
| 128 | 6,857.7 | 12.26 | 5.87 | 6.24 | 6.73 |

The streaming transducer uses fused Triton operations for token selection,
duration, prediction history and lane state. Active streams share a CUDA graph.
A finished lane keeps its frame overshoot while the others advance. One transfer
returns the emitted tokens and completion status for each replay. The CSV
also records device memory, stage timings, and per-pass text and token digests.

### Recognition checks

Each Russian FLEURS file starts with empty history. The [scoring runs](cuda-quality.csv)
sum word and character edits over the full development and test splits.

| Russian FLEURS | Files | WER | CER |
| --- | ---: | ---: | ---: |
| Streaming dev | 356 | 8.306% | 2.640% |
| Streaming test | 775 | 8.745% | 2.422% |
| Offline dev | 356 | 5.845% | 2.126% |
| Offline test | 775 | 6.309% | 2.186% |

### File throughput

The [CUDA queue](cuda-files.csv) measured **17,692×** for WAV files and
**21,137×** for resident PCM across repeated passes of the same 193-file
Balalaika corpus. These are aggregate rates. They do not predict the latency
of a single upload. Both cases compute features on each pass.
[Protocol](../../native/docs/benchmark.md#nvidia-cuda) · [Ordered groups](cuda-groups.csv) · [Decoder graph sweeps](cuda-graphs.csv)

## Browser accuracy

The [pause detector study](quality.csv) joins each FLEURS split in filename
order. The selected energy window covers 200 ms in Russian and Ukrainian
and 120 ms in the other tested languages. Each row includes configuration,
input length, reference coverage, word and character errors, cuts and a
segment digest. All 16 [input manifests](inputs.csv) have a beam-1 run with
an empty starting dictionary. The individual-clip [native Metal test](../verification.md#russian-asr-comparison)
resets at each utterance and uses its own scoring groups.

### Additional recordings with unchanged settings

The confirmation data consists of four ordered sections of the Russian training
split and four sections of Ukrainian. Together these contain 2,562 and 2,810
recordings respectively. The input files are separate from the development
and test splits. [Cut checksums](cuts.csv)

## Browser input and batching

The [queue measurements](browser.csv) use WebGPU on a MacBook Pro M4 Pro and
Windows with an RTX 4090. `full` denotes complete input files. `full-input`
uses the same five minutes of Russian dev audio under five read schedules.
The measurements describe this scheduling test only. For the current demo
files, see [time to text on each device](../file-windows.md#timing).

### Delayed input

Each entry below is the median full SDK call in milliseconds across nine
runs. At most two reads can be active. All five schedules must return the
same segment digest within each device.

| Schedule | MacBook Pro M4 Pro | Windows RTX 4090 |
| --- | ---: | ---: |
| fast | 512.7 | 130.1 |
| stall | 991.7 | 531.8 |
| paced | 710.5 | 609.3 |
| bandwidth | 1172.4 | 844.3 |
| mixed | 922.2 | 706 |

### Reading the data

A dedicated reader fetches the next range during decoding. If a phrase already
fits one model window, the live worker passes it directly to feature extraction.
[Draft replay counts](drafts.csv) separate boundary work from inference. The
[browser benchmark](../benchmarks.md#browser-sdk) explains elapsed and active
model time. [Live microphone tests](../file-windows.md#live-speech) cover latency
and CPU and GPU work during recording.
