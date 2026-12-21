# Speaker diarization in the browser

[Open Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/) · [Use the SDK](../README.md#javascript-api) · [Repeat the benchmarks](benchmarks.md#speaker-diarization) · [Joint timings](combined-runs.csv) · [Speaker-only timings](diarization-runs.csv) · [Quality CSV](diarization-quality.csv)

The app starts speaker analysis and transcription from the same decoded sound, for both audio and video. Opening the page allows the browser to prepare anonymous connections without requesting model files. Opening the file picker, dragging a file over either screen or choosing **Download now** starts the [missing downloads in parallel](benchmarks.md#parallel-model-downloads). The two [speaker models](../web/voice-models.js) total 29,831,155 bytes and use their own cache. Files, text, names and voice embeddings stay local.

Text appears as it is recognized. A monologue keeps its original paragraphs and timestamps without speaker labels or controls. When the app finds multiple voices, a button above the transcript shows the count. Select **2 speakers** in the English sample to see both readers. The timestamps in the list take you to each reader’s first line.

Use the list to edit names or adjust the count. Select a name in the transcript to correct one line or add a **New speaker**. Hiding names restores the original paragraphs and leaves the count button available. If you manually merge the voices into one, select **Speakers** to return to **Auto** with your previous edits. Copy and TXT include visible names and always include timestamps.

The [file startup comparison](startup.md) measures when speaker labels are ready, separately from the first paragraph and the complete transcript. With WebGPU, the speaker worker can compile its shaders while the two model files are still arriving.

## Combined processing

See the [December 18 before-and-after results](web-performance.md) for the current pipeline. The following December 17 measurements remain available for comparison.

The tables show the mode used in Instant Voice to Text. Each call transcribed an hour, analyzed speakers and, for video, produced a playable WAV. The English MP4 has a test pattern and AAC at 48 kHz, 64 kb/s. The Opus files are the two bundled recordings. The English files yielded two voices and the Russian file one. The same input produced identical text and turn hashes across devices. [All 32 runs](combined-runs.csv) · [Reproduce the experiment](benchmarks.md#combined-speech-and-speaker-processing).

The first series (`joint` in the CSV) uses an empty browser page with the single-file SDK after a 5.4 s warm-up. Values are medians. **First text** and **First analysis** are times to the first nonempty paragraph and first completed speaker batch. **ASR** and **Voices** count active model work on overlapping timelines. **Total** is the full SDK call including file reads, decoding and grouping. It excludes UI rendering and the initial network download. Only ASR time enters the app’s speed multiplier.

### MacBook Pro M4 Pro, Chrome 159

| Backend | Input | Runs | First text | First analysis | ASR | Voices | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WebGPU | English MP4 | 3 | 49.5 ms | 60.7 ms | 4.529 s | 3.583 s | 5.159 s |
| WebGPU | English Opus | 3 | 36.2 ms | 37.3 ms | 4.668 s | 3.748 s | 4.934 s |
| WebGPU | Russian Opus | 3 | 42.6 ms | 38.5 ms | 4.880 s | 4.032 s | 5.133 s |
| CPU | English MP4 | 2 | 543.2 ms | 155.5 ms | 33.032 s | 25.095 s | 33.068 s |

### Windows with RTX 4090, Chrome 158

| Backend | Input | Runs | First text | First analysis | ASR | Voices | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WebGPU | English MP4 | 3 | 93.1 ms | 88.4 ms | 0.673 s | 1.148 s | 3.869 s |
| WebGPU | English Opus | 3 | 74.2 ms | 62.4 ms | 0.795 s | 1.226 s | 1.554 s |
| WebGPU | Russian Opus | 3 | 88.0 ms | 57.3 ms | 0.853 s | 1.267 s | 1.690 s |
| CPU | English MP4 | 2 | 1034.7 ms | 347.8 ms | 66.027 s | 58.827 s | 66.110 s |

The CPU rows used six ASR workers and two speaker workers. The Windows CPU was an i7-11700KF. [Device details](verification.md#test-machines). On both machines the speaker model can begin before the first paragraph appears. The timeline is finalized at end of input so that a returning participant retains the same ID.

### MP4 repeat with partial playback

We repeated the MP4 measurements after adding playable audio on cancellation and handling more fragmented layouts (`review` in the CSV). Background CPU activity was higher on the Mac in this series. The differences include both machine load and code changes, so they cannot isolate the cost of partial playback. The text, speaker turns and same-backend word timings remained identical in both series.

| Machine | Backend | Runs | First text | First analysis | ASR | Voices | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| M4 Pro | WebGPU | 3 | 67.0 ms | 73.2 ms | 6.305 s | 7.819 s | 8.001 s |
| M4 Pro | CPU | 2 | 625.3 ms | 179.8 ms | 42.853 s | 32.961 s | 42.903 s |
| Windows RTX 4090 | WebGPU | 3 | 97.3 ms | 90.3 ms | 0.852 s | 1.135 s | 3.929 s |
| Windows RTX 4090 | CPU | 2 | 1022.6 ms | 337.6 ms | 66.330 s | 59.319 s | 66.414 s |

### Audio conversion

The browser reads container metadata and decodes only the sound track in a worker. Both models consume the same 16 kHz float samples. Integer downsampling, including 48 kHz to 16 kHz, uses a 128-tap SIMD filter with the same coefficients and delay as the general resampler. Other ratios, such as 44.1 kHz to 16 kHz, use the stateful polyphase filter.

We compared that fixed-rate filter to an experimental WebGPU compute shader on the two machines above. The shader used the same coefficients. Timing included uploading input, submitting the compute pass, staging and [mapping the result for CPU use](https://www.w3.org/TR/webgpu/#buffer-mapping). A 16-second test signal differed from the WASM reference by at most 1.2 × 10⁻⁷ per sample. These are filter measurements, separate from file decoding.

| Chrome, 48 → 16 kHz mono | Isolated 85 ms block, SIMD / GPU | Isolated 16 s block, SIMD / GPU | 16 s block with both models active, p95 SIMD / GPU |
| --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | 0.010 / 0.186 ms | 1.90 / 1.44 ms | 4.1–4.9 / 105.2–137.7 ms |
| Windows with RTX 4090 | 0.018 / 3.288 ms | 3.40 / 5.00 ms | 3.9–4.0 / 10.7–12.0 ms |

Isolated timings were medians of seven groups of warm operations. For contention, an independent conversion job ran during English Opus transcription and speaker analysis, with a 12 ms pause between submissions and at most 225 submissions per run. Each p95 range spans two runs. A large isolated GPU dispatch was fast on Apple Silicon. The queueing delay with two active models favored WASM for streaming conversion on both devices. The app uses WebGPU for the models when available.

### Effect of AAC compression

The joint path reproduced all six previously recorded hashes of speaker turns on the original [VoxConverse WAVs](#accuracy-on-larger-groups). They contain 14–21 reference speakers. We repeated the test with those recordings converted to MP4 with 48 kHz mono AAC at 96 kb/s. The reference annotations and scoring procedure were unchanged. Aggregate speaker-time-weighted DER was **11.40% on WAV** and **13.00% on the transcoded MP4 files**. This comparison includes resampling and codec changes. It measures errors assigning speech to speakers, separately from transcription accuracy. [Per-file counts and error components](combined-quality.csv).

## Speaker analysis alone

Measured on December 17, 2026. All rows use the browser SDK in an otherwise empty page. The inputs are one hour each. The meeting is the same interval of AMI IN1014 on both machines. The [English](../web/example-en.opus) and [Russian](../tests/fixtures/white-nights-ru.opus) readings of *White Nights* have two readers and one reader respectively. See [machine specifications](verification.md#test-machines).

**Analysis** is the median time spent running the speaker models, including their signal processing, plus global clustering. Overlapping work counts once. **Speed** is audio duration divided by that unrounded time. **SDK call** is the median wall time including worker startup, verification of cached weights, model initialization, file reads and decoding. Neither figure includes transcription, playback or rendering the UI. The first network download is excluded from these warm-cache runs.

### Browser on MacBook Pro M4 Pro

| Browser | Backend | Recording | Runs | Analysis | Speed | Best | SDK call | Regroup |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome 159 | WebGPU | AMI meeting | 3 | 2.412 s | 1,493× | 1,494× | 2.509 s | 3.9 ms |
| Chrome 159 | WASM CPU, 6 workers | AMI meeting | 3 | 9.930 s | 363× | 374× | 10.027 s | 4.4 ms |
| Chrome 159 | WebGPU | English sample | 3 | 2.030 s | 1,773× | 1,780× | 2.172 s | 2.2 ms |
| Chrome 159 | WebGPU | Russian sample | 3 | 2.067 s | 1,741× | 1,747× | 2.204 s | 2.7 ms |
| Playwright WebKit 27.2 | WebGPU | English sample | 3 | 2.945 s | 1,222× | 1,224× | 3.042 s | 2.0 ms |
| Playwright Firefox 162 | WASM CPU, 2 workers | English sample | 1 | 21.770 s | 165× | 165× | 21.941 s | 3.0 ms |

Firefox had no suitable WebGPU adapter in this test. The single run checks portability. The WebKit result is for the desktop test engine. Safari and physical mobile devices were not measured.

### Browser on Windows with RTX 4090

| Browser | Backend | Recording | Runs | Analysis | Speed | Best | SDK call | Regroup |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome 158 | WebGPU | AMI meeting | 3 | 1.386 s | 2,597× | 2,620× | 1.819 s | 5.5 ms |
| Chrome 158 | WASM CPU, 6 workers | AMI meeting | 3 | 24.335 s | 148× | 151× | 24.612 s | 8.8 ms |
| Chrome 158 | WebGPU | English sample | 3 | 1.083 s | 3,323× | 3,347× | 1.648 s | 4.3 ms |
| Chrome 158 | WebGPU | Russian sample | 3 | 1.122 s | 3,209× | 3,291× | 1.613 s | 5.6 ms |

The browser reported an NVIDIA Lovelace adapter. These are browser measurements. The [native CUDA benchmarks](verification.md#native-cuda) cover speech recognition separately. On the AMI hour, both CPUs and both GPUs produced the same 536 speaker intervals and four speakers. The SHA-256 values in the CSV cover the full series of turns. The median regrouping time measures a fresh grouping of saved observations without reading the audio or running either model.

## Accuracy on larger groups

The final held-out subset contains six English VoxConverse recordings selected for length and participant count. They total 1.91 hours. They were first scored after choosing the grouping rules. These are broadcast conversations, with different acoustics from a single meeting microphone.

| Recording | Reference speakers | Automatic count | Automatic DER | DER with count supplied |
| --- | ---: | ---: | ---: | ---: |
| nitgx | 21 | 20 | 12.73% | 12.05% |
| vzuru | 19 | 18 | 5.76% | 5.51% |
| jeymh | 18 | 17 | 17.19% | 17.23% |
| qajyo | 17 | 15 | 18.40% | 18.62% |
| lbfnx | 15 | 15 | 6.30% | 6.30% |
| qxana | 14 | 16 | 9.18% | 10.42% |
| **Pooled** | | | **11.40%** | **11.49%** |

The automatic count was exact once in six files. Mean absolute count error was 1.17. Giving the expected count can help separate similar voices or join fragments, but does not guarantee a lower error. Check the audio before attributing a quotation to someone.

## All evaluated recordings

The [83 recordings](diarization-quality.csv) span 12.10 hours. Results below use Chrome WebGPU on the M4 Pro and include development files. The CSV marks 40 development files, 19 earlier evaluation files revisited during development (`recheck`), 18 stress tests used to investigate short turns (`stress`) and the six final files above (`held`). These are selected subsets. They are not full-corpus scores.

| Dataset | Files | Speakers per file | Count exact | Automatic DER | With count supplied |
| --- | ---: | ---: | ---: | ---: | ---: |
| AMI, mixed headset | 2 | 4 | 2/2 | 12.22% | 12.22% |
| ICSI, interaction channel | 4 | 9–10 | 1/4 | 35.85% | 36.46% |
| AISHELL-4, first microphone | 3 | 6–7 | 2/3 | 12.28% | 11.95% |
| VoxConverse | 29 | 6–21 | 10/29 | 14.54% | 14.80% |
| Russian audiobook mixtures | 45 | 1–5 | 30/45 | 19.47% | 17.74% |
| **All** | **83** | **1–21** | **45/83** | **20.87%** | **21.01%** |

On the timed AMI hour, automatic DER was 10.45%. The hardest ICSI recording, Bed016, reached 54.95% DER. Missed speech alone accounted for 40.44 percentage points. The ICSI reference uses whole annotated segments, including pauses within them. On `rec_0597`, the model returned four active voices even with five requested. The interface lets you add the missing voice manually.

### Scoring and data

[The scorer](../scripts/diarization-score.mjs) integrates the exact interval boundaries. It finds one optimal one-to-one speaker mapping for the whole file, includes simultaneous speech and uses no forgiveness collar. DER is missed speech plus false alarms plus speaker confusion divided by reference speaker-seconds. A second of two simultaneous reference voices contributes two seconds. Pooled scores sum the durations before division. Supplying the count uses the same observations and reads only the number of reference IDs. No transcript or reference boundary enters the models. DER scores acoustic intervals. It does not measure ASR word errors or errors assigning individual words.

The CSV includes SHA-256 digests of the reference RTTM and the automatic JSON turns. Audio and annotations remain at their sources.

- **AMI.** [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/corpus/) through this [snapshot](https://huggingface.co/datasets/ggfox00000/dia-AMICorpus-all/tree/a249db53de253a3a0a864c93a51d613159dfec7c). Use `Mix-Headset.wav`. Score all of IS1009a and seconds 60–3660 of IN1014. For each of A–D, take timed non-punctuation words from the manual 1.6.2 XML, clip and shift to the selected interval, and merge consecutive words separated by less than 250 ms. This gives a word-derived reference.
- **ICSI.** [ICSI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/icsi/) through this [snapshot](https://huggingface.co/datasets/ggfox00000/dia-ICSIMeetingCorpus-all/tree/e0cf8ffbd8d4e6a876378e68bdba0119b382c9c8). Use each complete `Signals/<id>/<id>.interaction.wav`. Take positive-duration `Segment` elements from the original `.mrt` transcripts with a participant ID and nonempty text. Keep the supplied start and end times.
- **AISHELL-4.** [OpenSLR 111](https://www.openslr.org/111/) through the [test snapshot](https://huggingface.co/datasets/ggfox00000/dia-aishell4-test/tree/f2415e0e2749c94a2b48fa9b24d94b406a26ea00). Extract the first microphone of the eight-channel FLAC as 16 kHz mono PCM16 and use the matching test RTTM.
- **VoxConverse.** [Test WAVs](https://huggingface.co/datasets/ggfox00000/dia-voxconverse-test/tree/7e3ea2807400b9ed79451e20513f7a50ac4fd846/audio/test) and [official test RTTMs](https://github.com/joonson/voxconverse/tree/24bf60be297701cd7e4ef18550c6d390c1b87365/test). Use each complete file.
- **Russian.** [mexus/ru-book-mix-10h](https://huggingface.co/datasets/mexus/ru-book-mix-10h/tree/18655c48833c5acfcd868a36eb38465712d15f1c) test split. Decode each selected one-minute FLAC to mono PCM16 and use its provided RTTM. These are synthetic mixtures of narrators, not a meeting-room microphone.

## Live microphone and file consistency

The live reader analyzes audio as it arrives and refreshes provisional speaker groups. When one person speaks the app hides labels. Later speech can change earlier assignments. The final grouping uses the same observations as an upload of the recorded WAV and can still be edited in the speaker menu.

The original spacing for recordings around 94–261 seconds depended on the exact final duration. The new grid selects 32 observations from positions spaced 2.7 seconds apart. Every third position also lies on the 8.1-second long-recording grid. The file reader uses those same positions. This avoids a second analysis of earlier audio at stop. The short and long grids are unchanged. A single microphone can still miss quiet voices and separate similar voices incorrectly.

The [paired results](live-diarization.csv) compare the earlier grid at `69c8567` with the aligned grid in Chrome 159 on M4 Pro WebGPU. The seven original WAVs reproduced the turn hashes from [the previous report](diarization-quality.csv). We also tested the remaining 40 previously unused VoxConverse test files whose last annotated speech ended between 98 and 241 seconds. We used 16 spread across the duration range to compare spacing strategies and reserved the other 24 for the final check. The table reports pooled diarization error with automatic counts and the sum of absolute speaker-count errors.

| Set | Files | Earlier DER | Aligned DER | Earlier count errors | Aligned count errors |
| --- | ---: | ---: | ---: | ---: | ---: |
| Previous evaluation | 7 | 10.31% | 9.63% | 6 | 4 |
| Additional development | 16 | 16.42% | 15.79% | 22 | 25 |
| Held out | 24 | 14.77% | 15.11% | 23 | 19 |
| Total | 47 | 14.66% | 14.51% | 51 | 48 |

Both grids estimated the exact speaker count on 18 of 47 files. On the held-out subset the aligned grid had slightly higher DER and smaller count errors. The purpose of the change is to cut waiting time at stop. Accuracy still varies by recording. To repeat the comparison, use the VoxConverse sources above with the [speaker runner](benchmarks.md#speaker-diarization), one WAV and matching RTTM per row. For timing during capture, see [live microphone measurements](benchmarks.md#live-microphone).

## How it works and where it can fail

Packet decoding runs ahead of the feature worker by at most four windows. The feature worker keeps the original mono samples for speaker analysis, builds the playback track for video when requested and transfers the filter-bank features to the speech worker. A slow speaker model can consume the queued sound independently of the text. The first ten seconds can start speaker analysis before the full recording has decoded.

The engine checks silence against valid samples before normalization. It leaves silent positions on the timeline and skips their network calls. For active windows, independent sums run together without changing their order within each window. On adapters with GPU timestamp queries the first suitable batch compares two ways of running the four recurrent layers. Both compute the same gates. The engine keeps the faster layout when the difference is clear. It submits bounded groups of speaker embeddings to a shared workspace and reads back the vectors together.

The joint SDK path decodes once. Inside the feature worker, the speaker queue holds read-only PCM arrays and measures their size in bytes. The producer waits at 64 MiB, or 256 MiB on devices reporting at least 8 GB of memory. Cancelling speaker analysis releases a waiting producer. Keeping the arrays in the worker avoids copying queued windows into Blobs that WebKit can fail to read when the app runs from a local HTML file. The movie player has its own PCM16 copy.

A [local segmentation model](../NOTICE.md#speaker-models) tracks up to three voices in a ten-second window and up to two concurrent voices per frame. TitaNet-S projects isolated speech into 192-dimensional vectors. Overlapping windows are denser on short recordings and advance by 8.1 seconds on long ones. Rust SIMD and WGSL share the graph and weight layout. Each GPU dispatch stays within the adapter's buffer limits.

The global clustering step compares at most 1,280 observations sampled across the recording and assigns all remaining tracks to the resulting voices. It supports up to 32 groups. The retained observations allow count changes after workers exit. The limit is not a claim of reliable separation of 32 people.

Speaker IDs apply only within a file and grouping. They do not identify real people. A short interruption, similar voices, distant microphones, noise and fast turn-taking can lead to missing or extra groups. Simultaneous activity is present in the SDK timeline. The transcript still has a single text stream, so each word can be attributed to at most one voice.
