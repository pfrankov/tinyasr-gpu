# Pause placement for browser transcription

We evaluated 218 recordings with 401,313 reference words on a MacBook Pro with M4 Pro. Total duration was 48 h 42 min 34 s. The first pass searches for a quiet cut between 10 and 20 seconds. **Improve** can read up to 24 seconds and uses speaker turns from the first pass. Neither change adds model weights. Only an explicit Improve request runs another pass.

## Accuracy

Word error rate (WER) is the total edit count divided by the total reference word count. The earlier version is [273b6e8](https://github.com/pfrankov/tinyasr-gpu/tree/273b6e8d8f115aed71cf1445600525eed1de8910). All rows compare the same audio, language, model and scoring rules. Speaker analysis ran alongside recognition. No personal terms or stored history were supplied. The ranker and temporary dictionary used the recording in chronological order. References were read after inference.

| Collection | Recordings | Words | Earlier first | New first | Earlier Improve | New Improve |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 hours of books and 9 joined FLEURS files | 19 | 186,773 | 8.361% | 8.124% | 7.718% | 7.313% |
| 22 AMI meetings | 22 | 108,399 | 32.395% | 32.269% | 31.297% | 31.070% |
| 177 LibriSpeech chapters | 177 | 106,141 | 6.732% | 6.678% | 6.304% | 6.197% |
| **All 218** | **218** | **401,313** | **14.422%** | **14.263%** | **13.713%** | **13.435%** |

The new first pass saved 636 edits overall. It improved 105 recordings, tied on 24 and regressed on 89. The new version of Improve saved 1,115 edits compared with the earlier version, with 130 wins, 30 ties and 58 regressions. Both demo hours have a higher first-pass WER. [See the individual demo results](verification.md#one-hour-demo-wer).

The paired 95% interval for the overall WER change was −0.242 to −0.075 percentage points on the first pass and −0.374 to −0.187 after Improve. The first-pass difference on meetings alone is uncertain (−0.315 to +0.080). These are 10,000 bootstrap draws within collections, grouping chapters by reader, excerpts by book, meetings by recording and repeated FLEURS prompts by ID. The material also informed earlier window experiments. These intervals describe this sample.

[Per-recording counts](file-windows/recordings.csv) · [Paired intervals](file-windows/intervals.csv)

### What changed at the cuts

We fixed a region of three reference words on each side of every original first-pass cut. It covers 78,609 words after merging overlaps. Each condition uses the same region, including when its own cut moved. A deletion that spans a cut is assigned by the midpoint of its alignment range. Insertions use the reference position of the edit. A duplicate counts inserted words repeating an adjacent sequence of up to eight words. A true repetition present in the reference does not count as an extra insertion.

| Pass | Edits | Character error rate | Near old cuts | Elsewhere | Deleted words | Inserted repeats |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Earlier first | 57,877 | 7.656% | 12,951 | 44,926 | 30,326 | 56 |
| New first | 57,241 | 7.534% | 11,883 | 45,358 | 29,957 | 53 |
| Earlier Improve | 55,032 | 7.265% | 11,873 | 43,159 | 29,094 | 56 |
| New Improve | 53,917 | 7.035% | 11,071 | 42,846 | 28,370 | 52 |

The number of first-pass windows fell from 13,502 to 11,769. Moving cuts removed 1,068 edits around old boundaries and added 432 elsewhere. The encoder sees a different context throughout each changed window. A quieter cut can still split a word. Character error rate excludes spaces after [normalization](recognition.md#demo-word-error-rate).

### Isolating the contribution of speaker turns

The three intermediate 20-second controls use the same first-pass output. Improve always uses beam 5 with the existing selective beam-1 checks. All controls keep the acoustic pause search.

| Control | First-pass limit | Improve limit | Improve edits | WER |
| --- | ---: | ---: | ---: | ---: |
| Earlier build | 16 s | 16 s | 55,032 | 13.713% |
| Same cuts on both passes | 20 s | 20 s | 54,510 | 13.583% |
| Longer context | 20 s | 24 s | 54,152 | 13.494% |
| Longer context plus speaker turns | 20 s | 24 s | 53,921 | 13.436% |
| Final build with name and edit protection, larger batches | 20 s | 24 s | 53,917 | 13.435% |

Longer context saved 358 edits over the 20-second Improve control. The speaker map saved a further 231, including 141 on meetings. It changed cuts on 32 recordings. The other 186 retained the same cuts. At a transition the engine prefers a quiet gap only if the waveform supports the cut. A monologue uses the ordinary pause detector. Of 10,332 Improve windows, 2,916 exceeded 20 seconds. The English and Russian demos used 207 and 208 internal windows respectively.

The first alignment experiment assigned words by onset alone. It produced 64 inserted repeats. A shift of one encoder frame could put a word on one side of a paragraph while missing-speech protection restored the same word on the other. Checking the word that straddles a boundary against the original wording cut repeats to 52 and saved 22 edits. Paragraph times and speaker assignments remain tied to the original recording. [SDK usage and matching rules](recognition.md#improve-a-recording)

### Tied pauses

The nine FLEURS joins include intervals of digital silence. Two cut positions 20 ms apart can have the same energy but put the following syllable into different encoder frames. This [comparison](file-windows/pause-policy.csv) reuses 107,779 reference words from the main sample. The first pass isolates the pause choice. The later Improve runs also include a more consistent ordering for nearly tied paths.

| Choice | First edits | Improve edits |
| --- | ---: | ---: |
| Earlier 16 s build | 8,808 | 8,010 |
| First minimum | 8,409 | 7,466 |
| Middle of a flat minimum | 8,462 | 7,470 |
| Next full encoder frame at a tied minimum | 8,429 | 7,479 |
| Same shift inside at least 240 ms of silence | 8,415 | 7,465 |
| Only break ties between separate silent pauses | 8,408 | 7,466 |

Cutting at the start of a silent interval lost two real words when the same short phrase was repeated seven or 25 times. Aligning all long silent runs recovered them, but reduced the matched words on the separate 40.2 s Russian microphone test from 75 to 71. The release kept all repetitions and restored the 75 matched positions. Its acoustic choice changed the initial grid on 15 of 218 recordings compared with the 20 s control. The release preserves the original cut if there is only one pause or the minimum has nonzero energy.

### Reading the counts

In the recordings CSV, `first16` and `review16` are the earlier build. `first20` and `review20` use the intermediate 20-second build. `no_map` and `map` compare 24 seconds with and without the same speaker turns. `map_unaligned` is the early onset-only version. `first` and `improve` include the final dictionary changes plus checks for multiword edits. Each of these nine columns contains an edit count. `changed` flags recordings where the two 24-second acoustic grids differ. All 218 first-pass speaker timelines matched the earlier build. The file scores cover English, Russian and Ukrainian.

## GPU validation

An earlier browser buffer used nine bits for a token’s frame index. At one frame per 40 ms that covered 20.48 seconds. A 24-second window needs up to 600 frames. The new layout uses 10 bits for the frame, 15 for the local token ID and seven for confidence. Each token still occupies one 32-bit value. We checked the input shapes against fresh encoder plans at every supported length in the two encoder families. The native CLI retains its own 16-second limit.

The queue change was checked separately using all 218 recordings. Both schedules produced identical text, segment times and per-word timing and confidence data in all 436 passes. In three runs per device on two demo hours and four meetings, the new Mac and Windows results also agreed on every word and timestamp. Ten of 62,862 word cues differed by one confidence step between devices.

## Timing

Chrome 159.0.8154.110, WebGPU, three alternating build pairs per device and language. Values are medians in seconds. The model columns measure active ASR work without weights, file reads or setup. The last column runs from clicking **Improve** to the first frame with revised text. The first transcript is already available at click time. Each fresh browser starts with the same pinned weights. The table uses the first click in each profile. The [raw clicks](file-windows/clicks.csv) also contain a repeat after undo and the SDK wall times.

| Device | Hour | First model time, old → new | Improve model time, old → new | Click to text, old → new |
| --- | --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian | 4.066 → 4.129 | 7.078 → 6.789 | 7.283 → 7.304 |
| MacBook Pro M4 Pro | English | 3.936 → 3.998 | 5.916 → 6.062 | 6.097 → 6.598 |
| Windows RTX 4090 | Russian | 0.958 → 1.026 | 3.093 → 2.247 | 4.186 → 3.659 |
| Windows RTX 4090 | English | 0.903 → 0.969 | 2.376 → 1.965 | 3.441 → 3.436 |

The first pass cost about 0.06–0.07 s more per hour. The RTX 4090 saved 0.53 s from the click to revised text on the Russian hour, with little change on English. The M4 Pro added 0.50 s on the English hour. Model time alone would miss the wait for the revised text.

The first transcript remains available while Improve works. A device with enough memory can search up to 72 review windows in parallel. The adapter binding limit, encoder size and browser memory and core hints can all reduce that count. The worker schedules at most eight beam dispatches at a time, retaining decoder state on the GPU and reading the final tokens once. Longer queues caused a GPU process reset under load in desktop Playwright WebKit 27.2. The release test requires WebGPU on both passes.

### Memory

A separate Windows run sampled the test browser processes and their dedicated GPU allocations. On the Russian hour, the Improve peaks for the earlier build and this release were 939 and 1,061 MiB of dedicated GPU memory. Summed resident memory reached 1,684 and 1,742 MiB. Samples can miss short peaks. Summed process working sets may count shared pages twice. Apple unified memory is outside this dedicated-VRAM comparison. The largest measured change was on meeting TS3009b. Dedicated GPU memory during Improve rose from 917 to 1,197 MiB. In the [memory samples](file-windows/memory.csv), the shipping row includes the bounded queue. The 20, 24 and 24-full rows are intermediate controls.

## Live speech

The microphone and file reader confirm the same windows and speaker timing, on the same PCM16 audio. The app subscribes to drafts. The worker revises short phrases with up to six seconds of context, then checks the combined passage once with up to 14 seconds when 16 seconds have arrived. It reuses the result if that exact cut wins at confirmation. Only confirmed audio feeds the dictionary and ranker.

The [long test](benchmarks.md#word-latency) repeats hand-timed speech in real time, 40.2 s in Russian and 48 s in English. Each comparison alternates three pairs per language. It checks every take against a file replay in the same build. The same 531 matched word positions per build and device mode contribute to the timing distribution. The transcripts of repeated passages can align ambiguously. The probe covers these two clips, not the full 218-recording corpus.

All latency columns are milliseconds from the marked word end. First means the first visible correct word. Stable means the last change to that word. Stop is measured from the end of the input. Separate runs capture CPU process time across Chrome and elapsed WebGPU compute passes for speech and speakers. CPU and GPU deltas compare totals on equal audio durations. [All paired measurements](file-windows/microphone.csv)

| Browser device | First median | First p90 | Stable median | Stable p90 | Stop median | CPU time | GPU time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro · WebGPU | 197 → 156 | 523 → 512 | 209 → 177 | 653 → 699 | 58.5 → 70 | −11.3% | −3.5% |
| MacBook Pro M4 Pro · WASM CPU | 639 → 442 | 1274 → 997 | 643 → 456 | 1357 → 1142 | 522 → 625.5 | −16.5% | — |
| Windows RTX 4090 · WebGPU | 267 → 234 | 630 → 626 | 273 → 251 | 756 → 863 | 117.5 → 147.5 | −20.9% | −15.3% |
| Windows RTX 4090 · WASM CPU | 924 → 605 | 1758 → 1519 | 924 → 648 | 1758 → 1948 | 776 → 837.5 | −14.9% | — |

Some words did take longer on individual recordings. With WebGPU on Windows the English median changed from 228 to 228.5 ms and its 90th percentile from 534 to 620 ms. On the Mac the Russian 90th percentile went from 712 to 858 ms. The combined first-word median, arithmetic mean and 90th percentile fell in all four device modes. Each comparison uses exactly the same matched reference positions.

On the M4 Pro the [macOS process counters](../scripts/live-counters.c) reported 25.5% less energy for the measured Chrome processes with WebGPU and 20.9% less in CPU mode. These counters do not measure battery drain or temperature for the whole laptop.

The early text and the final correction are separate events. The slowest stabilizations can take longer and ending the recording can require more work. SDK clients that omit `onPartial` receive confirmed windows only. With no drafts, a long recording needs 22 s for the first immutable cut, up from 18 s. The benchmark measures the interactive app with drafts enabled.

### Additional preview trial

We also tested asking for the next draft one microphone block earlier after hearing a changed word. This was allowed at most once every two seconds and only when a draft cost at most 40% of one 128 ms audio block. The 48 extra WebGPU takes used fresh pairs against the 16-second build. All final words, times and speakers matched the selected 20-second schedule.

| Alternate schedule vs earlier release | Median, ms | 90th percentile, ms | CPU time | GPU time |
| --- | ---: | ---: | ---: | ---: |
| M4 Pro | 201 → 149 | 532 → 476 | −9.3% | −1.0% |
| RTX 4090 | 263 → 232 | 631 → 639 | −19.4% | −8.9% |

The alternate schedule reduced the median on both devices. It missed the requirement that first appearance at the 90th percentile should also be at least as fast on both. The release keeps one schedule. [Trial results by language](file-windows/early-preview.csv)

## Shortened pauses

The two [stress controls](file-windows/continuous-speech.csv) remove most low-energy material between phrases in the long FLEURS test joins. These reuse the same reference words and stay outside the main total.

| Language | Earlier first | New first | Earlier Improve | New Improve |
| --- | ---: | ---: | ---: | ---: |
| Russian | 7.157% | 6.892% | 6.448% | 6.044% |
| English | 10.842% | 10.670% | 9.888% | 9.566% |

## Reproduction

The [benchmark guide](benchmarks.md#measure-the-improve-button) includes the two-build browser command. Reference material comes from the [two public demos](../NOTICE.md#one-hour-recordings), seven other Russian reading hours and the earlier Russian demo, [FLEURS](optimization/inputs.csv), [LibriSpeech](https://www.openslr.org/12/) test-clean and test-other, and the [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/download/) manual transcript release 1.6.2 with Mix-Headset audio. The first ten AMI IDs are in the [meeting manifest](ranking/meetings.csv). The recordings CSV lists the other twelve IDs. The headset mix includes overlapping speech.

Run `node --test tests/file-windows.test.mjs` to verify the checked-in counts and paired runs. The reference words never enter inference.
