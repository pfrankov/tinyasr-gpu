# Earlier comparison of two beam-4 passes

This report covers the December 19 experiment. See the [current Improve results](../verification.md#one-hour-demo-wer) for beam 5 with selective boundary checks.

[Try the app](https://pfrankov.github.io/tinyasr-gpu/) · [Reproduce the measurements](../benchmarks.md#measure-the-improve-button) · [SDK and editing behavior](../recognition.md#improve-a-recording) · [Scenarios in Russian](scenarios.ru.md)

The new second pass made **150 fewer word errors than the previous Improve button** across 243,066 reference words. The standard transcription made 17,939 errors, the previous second pass made 16,768 and the new one made 16,618. The improvement over the earlier button is small. A specific passage can still get worse.

Measured on December 19, 2026 against [58a9cbc](https://github.com/pfrankov/tinyasr-gpu/commit/58a9cbccd8dc94c273daf38fc71ed6a6f78b54de) on a MacBook Pro with an M4 Pro and 24 GiB of memory, macOS 27.2.1 and Chrome 159.0.8154.110. All WebGPU runs required the hardware adapter.

## Accuracy

Each cell below counts word errors. **First** is the standard beam-1 transcript. **Previous** is the original beam-4 pass. **Audio** adds bounded gain to very quiet passages with pauses. **Current** also compares the timing of the two readings to catch dropped phrases. The initial transcription and the second pass use the same checkpoint. No third inference is required.

| Recordings | Files | Reference words | First | Previous | Audio | Current |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian FLEURS test | 775 | 15,105 | 931 | 894 | 894 | 894 |
| English FLEURS test | 647 | 14,573 | 1,282 | 1,181 | 1,171 | 1,169 |
| Ukrainian FLEURS test | 750 | 14,373 | 983 | 934 | 926 | 926 |
| Russian Balalaika | 193 | 63,023 | 4,753 | 4,488 | 4,488 | 4,463 |
| Russian FLEURS dev | 356 | 6,501 | 387 | 378 | 364 | 364 |
| English FLEURS dev | 394 | 8,323 | 825 | 748 | 737 | 737 |
| Ukrainian FLEURS dev | 325 | 5,900 | 426 | 404 | 396 | 396 |
| German FLEURS dev | 363 | 7,410 | 655 | 595 | 592 | 592 |
| French FLEURS dev | 289 | 7,021 | 608 | 571 | 564 | 564 |
| Russian FLEURS train | 2,562 | 48,904 | 3,555 | 3,319 | 3,297 | 3,277 |
| Ukrainian FLEURS train | 2,810 | 51,933 | 3,534 | 3,256 | 3,236 | 3,236 |
| **Total** | **9,464** | **243,066** | **17,939** | **16,768** | **16,665** | **16,618** |

- Across 37.81 hours, word error rate (WER) went from 7.380% on the first pass to 6.899% on the previous button and 6.837% on the new button. Character error rate went from 2.540% to 2.372% and 2.325%, respectively. The number of entirely empty files went from 2 to 3 and then to 1.
- Against the previous button, 244 files improved, 181 worsened and 9,039 kept the same word error count. The time comparison selected 15 original windows out of 12,882. The quiet-audio change accounted for 103 fewer word errors. Keeping intact windows accounted for another 47.
- On the 2,172 FLEURS test files alone, the previous button made 3,009 word errors and the current one made 2,989 (6.831% → 6.785%). The Russian test subset tied on word errors while character errors fell from 1,719 to 1,658. The default transcripts, word timings and scores matched across builds for these 2,172 files.

[Per-corpus counts and input digests](quality.csv) use the [pinned FLEURS splits](../optimization/inputs.csv) and [Balalaika preparation](../benchmarks.md#corpora-and-accuracy). We processed each source file separately, retaining its own window boundaries while batching model work. The additional train splits were used for evaluation. No weights were trained or changed. Development, test and additional recordings contributed to evaluating the choices. The aggregate describes these files and is not an estimate for every language, microphone or meeting.

The [scorer](../../native/tinyasr_cuda/score.py) normalizes case, Unicode and Russian ё, then sums edit distances per file. Every reference and every empty result counts. We used word scores with no user dictionary or manual edits. We scored the selected ASR text before any display-time spelling suggestions or automatic changes. These metrics do not measure punctuation or speaker assignments.

## What changed on individual recordings

- In Russian FLEURS dev `2072451163826866964.wav`, the old second pass lost the opening part of a sports report. The new audio preparation recovered the part about the athlete from Mexico. The name was still misspelled.
- In Balalaika `balalaika_983YvXmHtko_1218p48_1252p18.wav`, the old button dropped “Говорит она.” The new result keeps both words. For both examples we checked the actual app and TXT downloads on WebGPU and CPU. The new builds exported identical bytes across those two backends.
- The 48-entry [dictionary check](../recognition.md#names-and-technical-terms) stayed at 24/36 correct targets on clean synthetic speech and 19/36 with added noise. The change does not establish an improvement for proper names.
- All 60 synthetic noise-only clips remained empty. On 89 quiet Russian dev clips scaled to −51 dBFS RMS, errors fell from 94 to 90. Two further 89-clip groups with added noise kept their previous counts of 119 and 192. These derived samples are excluded from the table.

## Time from click to text

Each [pair](runs.csv) used two fresh browser processes. The order alternated across four pairs per language. After the demo hour finished, we measured the first **Improve** click and a repeat after **Undo improvement**. Each cell gives the median of four measurements in seconds, followed by the minimum in parentheses.

| One-hour input | Previous click | Current click | Previous model | Current model |
| --- | ---: | ---: | ---: | ---: |
| Russian, first click | 11.91 (7.45) | 9.36 (6.75) | 11.77 (7.35) | 9.20 (6.65) |
| Russian, repeat | 10.61 (7.09) | 11.24 (6.93) | 10.47 (7.02) | 11.13 (6.85) |
| English, first click | 13.58 (9.99) | 10.65 (9.55) | 13.48 (9.89) | 10.55 (9.45) |
| English, repeat | 12.43 (10.16) | 9.94 (7.75) | 12.35 (10.09) | 9.86 (7.67) |

The click interval ends at the first animation frame after the new document is ready. Model time excludes downloads, file preparation and display work. The app uses model time for its speed multiplier. The new Russian first click ran at 391.5× by median model time, with a best run of 541.1×. English measured 341.3× and 380.9×. Speaker analysis completed before all clicks.

Background workloads varied during the comparison. Even the unchanged Russian first pass differed by 1.63 s in median model time between groups. The Russian repeat took 0.63 s longer at the median. These runs show a range of observed latency and cannot establish a consistent speedup.

### Isolating the additional work

We decoded the Russian hour once and passed the same PCM windows to both [WASM feature extractors](../../scripts/benchmark-improve-audio.mjs). Each condition had a warm-up and [eight alternating pairs](features.csv). Median time for feature extraction went from 432.1 to 450.7 ms. The median paired difference was **+16.8 ms for the hour**. The new features differed in 39 of 279 windows. Reducing every sample to 1/32 of its amplitude made all 279 windows qualify and increased the paired difference to +106.1 ms. All waveform levels and sample counts matched. This work can overlap inference, so adding it to the click times would count it twice.

On [CPU with one WASM worker](cpu.csv), the 14.22-second Russian sports clip took 967.6 → 915.5 ms per full SDK call at the median. Model time was 963.4 → 911.1 ms. The best calls were 886.9 and 787.0 ms. We used four batches of six warm calls in old, new, new, old order. A single short clip does not determine the speed of a long CPU recording.

## Browser checks

- Chrome ran the [English hour](../../tests/refinement.mjs) on the website build and the standalone HTML. Stopping, a worker failure, a successful retry and undo kept the correction, query, speaker names and playback position. The transcript stayed in place at widths of 320, 390, 768 and 1,280 pixels.
- After the browser released both models, [offline Improve](../../tests/drop.mjs) reopened the speech worker alone and released it again after the idle deadline. Dropping another file during the second pass started the new transcription.
- A [virtual microphone](../../tests/microphone.mjs) supplied known speech in Chrome with WebGPU and in Firefox 162 and Playwright WebKit 27.2 on CPU. The saved WAV matched byte for byte before and after Improve. [MP4 and MOV checks](../../tests/video.mjs) also passed in Chrome.
- Replaying identical [live microphone blocks](../../scripts/benchmark-live-words.mjs) for 13.4 s in Russian and 16 s in English produced the same final segments and speaker turns across builds on both CPU and WebGPU. This check compares outputs within each backend. It does not estimate power use.
