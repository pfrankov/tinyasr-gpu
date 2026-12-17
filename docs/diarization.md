# Speaker diarization in the browser

[Open Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/) · [Use the SDK](../README.md#label-speakers-on-demand) · [Repeat the benchmarks](benchmarks.md#speaker-diarization) · [Timing CSV](diarization-runs.csv) · [Quality CSV](diarization-quality.csv)

**Label speakers** runs after transcription. It analyzes the original recording on the device without repeating speech recognition. The two [pinned models](../web/voice-models.js) total 29,831,155 bytes. The first click downloads them from Hugging Face. The browser verifies each file and keeps its cache separate from language packages. Audio, text, names and speaker embeddings stay local. Changing files clears the current speaker list and edits.

Click the count to name participants, jump to a first line or revise the expected number of speakers. Click a name in the transcript to reassign one line or choose **New speaker**. Names and corrections belong to the current grouping. Returning to **Auto** restores its edits. Hiding names restores the original paragraphs. Copy and TXT always include timestamps.

## Speed

Measured on December 17, 2026. All rows use the browser SDK in an otherwise empty page. The inputs are one hour each. The meeting is the same interval of AMI IN1014 on both machines. The English and Russian [LibriVox samples](../NOTICE.md#one-hour-recordings) have two readers and one reader respectively. See [machine specifications](verification.md#test-machines).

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

## How it works and where it can fail

The SDK decodes the original file again in a worker, retaining only bounded PCM batches. A [local segmentation model](../NOTICE.md#optional-speaker-models) tracks up to three voices in a ten-second window and up to two concurrent voices per frame. TitaNet-S projects isolated speech into 192-dimensional vectors. Overlapping windows are denser on short recordings and advance by 8.1 seconds on long ones. Rust SIMD and WGSL share the graph and weight layout. Each GPU dispatch stays within the adapter's buffer limits.

The global clustering step compares at most 1,280 observations sampled across the recording and assigns all remaining tracks to the resulting voices. It supports up to 32 groups. The retained observations allow count changes after workers exit. The limit is not a claim of reliable separation of 32 people.

Speaker IDs apply only within a file and grouping. They do not identify real people. A short interruption, similar voices, distant microphones, noise and fast turn-taking can lead to missing or extra groups. Simultaneous activity is present in the SDK timeline. The transcript still has a single text stream, so each word can be attributed to at most one voice.
