# Pause placement for browser transcription

We evaluated 218 recordings with 401,313 reference words on a MacBook Pro with M4 Pro. Total duration was 48 h 42 min 34 s. The first pass searches for a quiet cut between 10 and 20 seconds. **Improve** can read up to 24 seconds and uses speaker turns from the first pass. Neither change adds model weights. Only an explicit Improve request runs another pass.

## Accuracy

We score each full recording after [normalization](recognition.md#demo-word-error-rate).
The first pass learns from the recording. Improve reuses that context to review the
audio with beam 5 and checks uncertain joins with beam 1.

| Input | Recordings | Reference words | First pass | Improve |
| --- | ---: | ---: | ---: | ---: |
| Audiobooks | 10 | 78,994 | 8.565% | 7.840% |
| FLEURS joins | 9 | 107,779 | 7.801% | 6.927% |
| AMI meetings | 22 | 108,399 | 32.269% | 31.070% |
| LibriSpeech chapters | 177 | 106,141 | 6.678% | 6.197% |
| All | 218 | 401,313 | 14.263% | 13.435% |

[Per-recording counts](file-windows/recordings.csv) · [Paired 95% intervals](file-windows/intervals.csv)

### Errors near cuts

The scorer uses the same regions for both passes. It marks three reference words
on either side of fixed 16-second control cuts and merges overlaps. These regions
cover 78,609 words. A boundary error can also reflect a change in language context
or imperfect word alignment.

| Pass | Word edits | CER | Near cuts | Elsewhere | Deletions | Inserted repeats |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First pass | 57,241 | 7.534% | 11,883 | 45,358 | 29,957 | 53 |
| Improve | 53,917 | 7.035% | 11,071 | 42,846 | 28,370 | 52 |

### Isolating the contribution of speaker turns

On the same first-pass text, the 24-second acoustic review made 54,152 edits
without a speaker map and 53,921 with it. Speaker turns changed the grid in
32 recordings. The interval for the pooled WER difference was −0.095 to −0.018
percentage points. A control that used onset alone to align the words made
22 additional errors. In the CSV these conditions are `no_map`, `map` and
`map_unaligned`. `first` and `improve` include dictionary and multiword edit checks.

### Tied pauses

The nine FLEURS joins include intervals of digital silence. Two cut positions 20 ms apart can have the same energy but put the following syllable into different encoder frames. This [comparison](file-windows/pause-policy.csv) reuses 107,779 reference words from the main sample. The first pass isolates the pause choice. The later Improve runs also include a more consistent ordering for nearly tied paths.

| Choice | First edits | Improve edits |
| --- | ---: | ---: |
| First minimum | 8,409 | 7,466 |
| Middle of a flat minimum | 8,462 | 7,470 |
| Next full encoder frame at a tied minimum | 8,429 | 7,479 |
| Same shift inside at least 240 ms of silence | 8,415 | 7,465 |
| Only break ties between separate silent pauses | 8,408 | 7,466 |

The chosen [tie policy](file-windows/pause-policy.csv) applies only to separate
silent intervals with equal minima. It kept all seven and 25 repetitions of a
short stress phrase and all 75 matched word positions in the Russian microphone
test. A single pause or a nonzero minimum keeps the initial cut.

## GPU validation

A 24-second window needs up to 600 encoder frames. Each 32-bit entry uses
10 bits for the frame, 15 for the token and seven for confidence. We checked
both encoder families at every supported length. In three runs per device,
the Mac and Windows transcripts and word times matched on both demo hours
and four meetings. Ten of 62,862 word confidence values differed by one step.

## Timing

Chrome 159.0.8154.110 with WebGPU. Each value is the median in seconds over
three runs on the specified device. The first two columns measure active model
work. The last column runs from clicking Improve until the revised text appears.
[All runs](file-windows/clicks.csv) include a separate repeat after undo.

| Device | Hour | First model time | Improve model time | Click to text |
| --- | --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | Russian | 4.129 | 6.789 | 7.304 |
| MacBook Pro M4 Pro | English | 3.998 | 6.062 | 6.598 |
| Windows RTX 4090 | Russian | 1.026 | 2.247 | 3.659 |
| Windows RTX 4090 | English | 0.969 | 1.965 | 3.436 |

The first transcript remains available while Improve works. A device with enough memory can search up to 72 review windows in parallel. The adapter binding limit, encoder size and browser memory and core hints can all reduce that count. The worker schedules at most eight beam dispatches at a time, retaining decoder state on the GPU and reading the final tokens once. Longer queues caused a GPU process reset under load in desktop Playwright WebKit 27.2. The release test requires WebGPU on both passes.

### Memory

On the Windows PC, the [browser process samples](file-windows/memory.csv)
showed 1,061 MiB of peak dedicated GPU memory and 1,742 MiB of summed resident
memory during Improve on the Russian hour. Samples can miss short peaks and
shared pages can appear in more than one process.

## Live speech

The microphone and file reader confirm the same windows and speaker timing, on the same PCM16 audio. The app subscribes to drafts. The worker revises short phrases with up to six seconds of context, then checks the combined passage once with up to 14 seconds when 16 seconds have arrived. It reuses the result if that exact cut wins at confirmation. Only confirmed audio feeds the dictionary and ranker.

The [microphone test](benchmarks.md#word-latency) uses 40.2 s of Russian and
48 s of English speech. Each device and backend contributes three runs in each
language. We measure the first visible correct word and the time it stabilizes
relative to the marked word end. There are 531 matched positions per row.
[Individual observations](file-windows/microphone.csv) include the input and
transcript digests, word indices, and separate workload measurements.

| Device | First median | First p90 | Stable median | Stable p90 | Stop median |
| --- | ---: | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro · WebGPU | 156 ms | 512 ms | 177 ms | 699 ms | 70 ms |
| MacBook Pro M4 Pro · WASM CPU | 442 ms | 997 ms | 456 ms | 1142 ms | 625.5 ms |
| Windows RTX 4090 · WebGPU | 234 ms | 626 ms | 251 ms | 863 ms | 147.5 ms |
| Windows RTX 4090 · WASM CPU | 605 ms | 1519 ms | 648 ms | 1948 ms | 837.5 ms |

A word can appear early and still change as the speaker continues. Stopping
the microphone also flushes pending audio.

## Shortened pauses

The [continuous-speech controls](file-windows/continuous-speech.csv) remove
most low-energy material between phrases in the two FLEURS test splits.

| Language | First WER | Improve WER |
| --- | ---: | ---: |
| Russian | 6.892% | 6.044% |
| English | 10.670% | 9.566% |

## Reproduction

The [benchmark guide](benchmarks.md#measure-the-improve-button) describes the browser measurements. Reference material comes from the [two public demos](../NOTICE.md#one-hour-recordings), seven other Russian reading hours and the Russian *White Nights* control, [FLEURS](optimization/inputs.csv), [LibriSpeech](https://www.openslr.org/12/) test-clean and test-other, and the [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/download/) manual transcript release 1.6.2 with Mix-Headset audio. The first ten AMI IDs are in the [meeting manifest](ranking/meetings.csv). The recordings CSV lists the other twelve IDs. The headset mix includes overlapping speech.

Run `node --test tests/file-windows.test.mjs` to verify the checked-in counts and timing runs. The reference words never enter inference.
