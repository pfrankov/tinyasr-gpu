# Ranking during ordinary transcription

[Demo](https://pfrankov.github.io/tinyasr-gpu/) · [Reproduce the tests](../benchmarks.md#measure-first-pass-ranking) · [224 timed calls](first-pass-runs.csv) · [Accuracy by dataset](first-pass-quality.csv)

**The default decoder made 120 fewer word errors on 80,765 reference words.** It kept one acoustic path. Median WebGPU time for an hour changed by −19.9 to +14.7 ms across four device and recording combinations. The larger search remains available through **Improve**.

## Accuracy

The table compares the [previous default](https://github.com/pfrankov/tinyasr-gpu/tree/5c320086a16ff5639418b1032eec510fcca5a031), the new default and a second pass with missing-speech protection. The last column counts files where first-pass WER decreased or increased. Each row uses the same recordings, word normalization and file boundaries for all modes.

| Recordings | Files | Reference words | Previous WER | Ranked WER | Improve WER | Better / worse |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian FLEURS test | 775 | 15,105 | 6.164% | 5.991% | 5.806% | 27 / 1 |
| English FLEURS test | 647 | 14,573 | 8.797% | 8.722% | 7.946% | 11 / 0 |
| Ukrainian FLEURS test | 750 | 14,373 | 6.839% | 6.637% | 6.297% | 32 / 3 |
| German FLEURS test | 862 | 18,717 | 8.484% | 8.281% | 7.512% | 38 / 1 |
| French FLEURS test | 676 | 17,997 | 9.446% | 9.357% | 8.613% | 16 / 0 |
| **Five test splits** | **3,710** | **80,765** | **8.028%** | **7.880%** | **7.300%** | **124 / 5** |
| Long Russian files, Balalaika | 193 | 63,023 | 7.542% | 7.477% | 7.029% | 40 / 11 |
| English meetings, AMI | 10 | 44,838 | 30.771% | 30.757% | 29.897% | 6 / 0 |

On the five test splits the error count went from 6,484 to 6,364, a drop of 0.149 percentage points or 1.85% relative. The other 3,581 files tied in word error count. Character error rate went from 2.721% to 2.694%. The 95% paired bootstrap range for the change in WER was −0.183 to −0.117 percentage points. We resampled 350 sentence IDs 10,000 times, keeping speakers and translations of a prompt together and dividing total errors by total reference words on each draw. This describes the sample and does not establish the gain on arbitrary speech.

The Russian test improved on 27 files and lost one. For example, the ranker preferred `Гаити` to `Гаите`. In clip `8661794818516617222.wav`, it also changed the correct name `Шехар` to `Шахар`. Repeating that exact clip with `Шехар` in the personal dictionary kept the reference spelling. That manual check is outside the totals.

The gain on meetings was very small, six word errors across ten files. AMI includes overlapping voices. We scored the complete speech in time order without speaker labels. Balalaika has machine references. We keep both sets separate from FLEURS. The [CSV](first-pass-quality.csv) also includes the five development splits and a repeated-sentence control.

### A separate check on audiobook chapters

After choosing the word tables and the first-pass policy, we ran both [LibriSpeech test sets](https://www.openslr.org/12/) without further tuning. The same chapters went through all modes. We had not used these recordings to select the ranking settings. We cannot rule out overlap with training data for the upstream speech recognizer.

| Test set | Chapters | Words | Previous | Ranked | Improve |
| --- | ---: | ---: | ---: | ---: | ---: |
| test-clean | 87 | 53,120 | 4.735% | 4.680% | 4.441% |
| test-other | 90 | 53,021 | 8.853% | 8.787% | 8.199% |
| **Combined** | **177** | **106,141** | **6.792%** | **6.732%** | **6.318%** |

The default removed 64 word errors across the two sets, from 7,209 to 7,145. Of 177 chapters, 54 improved, 3 worsened and 120 tied. Improve made 6,706 errors. We joined 5,559 utterances by chapter with 100 ms of silence between clips so the decoder could use earlier phrases. Compare these figures within this experiment. Standard utterance-level benchmarks use different boundaries and may normalize text differently. [Counts and hashes](first-pass-books.csv) · [Reproduction](../benchmarks.md#check-ranking-on-new-audiobook-chapters)

LibriSpeech by Vassil Panayotov, Guoguo Chen, Daniel Povey and Sanjeev Khudanpur is distributed by OpenSLR under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The repository includes only aggregate measurements and preparation code for these test sets.

### What changed

The earlier [9 ms per hour measurement](README.md) started with alternatives already computed by beam 4. Obtaining those paths accounts for most of the extra time.

1. The CPU decoder and WebGPU kernel already compared the best two nonblank scores to measure confidence. They now retain the second token ID as well. The shader writes the IDs backwards in unused space in the existing readback. The primary tokens always take precedence. Dense windows over 1,000 emissions ignore the tail.
2. The [ranker](../../web/rerank.js) checks a local spelling change against the acoustic margin, known words and earlier phrases. It changes at most one word per window, preserves case and timing, excludes explicit terms and protects inflections. A changed ending cannot shorten the word and must have a logit gap of at most one. The length difference is at most one character. Later token predictions still depend on the original acoustic choice.
3. Completed microphone windows use the same checks. Revisable drafts never update the ranker's vocabulary. Both the vocabulary and recent phrase history are local to one pass.
4. **Improve** follows up to four paths, compares complete readings and keeps earlier passages if confident speech disappears. A standalone SDK call with `beam: 4` has no prior version. Use `selectRefinedSegments` to apply the same protection.

For the first-pass policy we compared conservative rules on the five development splits, Balalaika and six AMI development meetings. The ending and length checks cut the number of worsened files from 22 to 15 and increased net word errors removed from 88 to 93 on those inputs. We had inspected initial results on the Russian, English and Ukrainian test splits before this selection. The German and French test splits were first scored after the acoustic rule was fixed. We also compared the table sizes on all five splits. Treat these figures as a paired engineering comparison. No additional fitting of the four model coefficients took place.

### A false spelling match exposed by word review

The first implementation passed an implausible spelling of the Russian reader’s name through a probabilistic word lookup. It also raised the number of review items in the Russian demo from six to seven. We checked all selected spellings against the exact source lists. Including the two demos, development data and repeated-sentence control, 85 of 546 selected words were absent from the original lists. A selection outside a list can be supported by earlier speech, so this count alone does not prove a transcription error.

The [table experiment](word-tables.csv) replays identical acoustic candidates. At the original vocabulary size, 14 bits per entry nearly eliminated unlisted selections. Adding 25% more words and using 16 bits per entry with ten probes left one unlisted selection in 484 changes. It also removed seven more test errors on the first pass and ten after Improve compared with the initial prototype. The review count returned to six and fell to five after one correction. The [builder](../../scripts/build-rank-lexicons.py) produces the same tables twice from pinned data.

## Time per hour

Medians in milliseconds, measured on December 19, 2026 UTC. Each cell in the three model columns gives the median followed by the fastest call in parentheses. The last two columns use the ranked default.

| Hardware and backend | Demo | Previous | Ranked | Direct beam 4 | First text | Whole SDK call |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Windows RTX 4090, WebGPU | RU | 605.1 (591.9) | 598.6 (589.1) | 2,641.9 (2,633.4) | 43.6 | 1,089.4 |
| Windows RTX 4090, WebGPU | EN | 558.7 (544.6) | 557.5 (544.1) | 2,106.9 (2,102.3) | 38.6 | 1,111.8 |
| MacBook Pro M4 Pro, WebGPU | RU | 3,073.0 (2,993.5) | 3,053.1 (3,004.6) | 6,017.2 (5,992.7) | 41.3 | 3,103.8 |
| MacBook Pro M4 Pro, WebGPU | EN | 3,000.7 (2,914.2) | 3,015.4 (2,914.4) | 5,233.3 (5,220.7) | 35.3 | 3,060.2 |
| MacBook Pro M4 Pro, CPU | RU | 32,246.1 (31,543.3) | 32,031.4 (31,104.6) | — | 595.5 | 32,062.0 |
| MacBook Pro M4 Pro, CPU | EN | 31,703.0 (31,506.4) | 31,539.8 (31,083.9) | — | 539.4 | 31,571.1 |

The [SDK runner](../../scripts/benchmark.mjs) opened the same mono Opus hour in each version with word scores, a clean dictionary and speaker analysis disabled. Model time includes inference and ranking. The whole call also includes audio preparation and delivery. A 5.4 s warm-up loaded the weights before timing. Chrome 158.0.8127.36 on Windows and 159.0.8154.110 on macOS used the same SDK files. The [raw rows](first-pass-runs.csv) include the transcript and timed segment fingerprints. All machines agreed on transcript text for each matching mode. Timed metadata can differ across devices.

WebGPU used all six orders of the three modes with three calls in each fresh browser, for 18 observations per mode, recording and device. A, F and W denote the previous, ranked and four-path calls. The table pools all calls. Taking the median of the six paired differences between within-round medians instead gives −3.2 ms (RU) and −1.2 ms (EN) on Windows, −0.7 ms (RU) and +1.8 ms (EN) on Mac. Small differences change sign across rounds. CPU used six workers and only two observations per mode in opposite orders. These CPU runs check compatibility and provide a rough timing comparison. An incomplete Windows trial stopped during SDK setup. The table uses the complete rerun of the six orders.

Across the five FLEURS test splits the batch runner spent 66.2 ms extracting and ranking alternatives for 41,900 seconds of audio, **5.7 ms per audio hour**. This excludes changes in kernel time. Individual client latency is better represented by the complete measurements above.

### Cold startup with all app models

We dropped the same hour on the Windows app with no delay between file entry and the drop. Each build ran in a fresh Chrome context, then replayed the file with saved weights. Four paired rounds alternated build and language order. The [32 observations](first-pass-startup.csv) used a local shared 100 Mbit/s limit and a 50 ms response delay. This measures the effect of the increased word table with actual speech, speaker and search models under controlled network conditions. Public CDN response time can differ.

| Recording and cache | First text, previous → ranked | Full text, previous → ranked | Speakers ready, previous → ranked |
| --- | ---: | ---: | ---: |
| Russian, empty | 4.687 → 4.734 s | 6.095 → 6.191 s | 6.987 → 7.021 s |
| Russian, saved | 1.147 → 1.150 s | 2.538 → 2.549 s | 2.653 → 2.616 s |
| English, empty | 4.406 → 4.432 s | 5.743 → 5.772 s | 6.713 → 6.731 s |
| English, saved | 1.091 → 1.088 s | 2.449 → 2.424 s | 2.601 → 2.599 s |

Both builds made six weight requests with an empty cache and zero with saved weights. To reproduce, use `node scripts/benchmark-startup.mjs ru 0 100 1` and repeat with `en` in each checkout. Use the matching benchmark script and tables for each revision.

## Archived demo scores

This experiment used the two readings of *White Nights* and the [previous demo workflow](https://github.com/pfrankov/tinyasr-gpu/blob/8becc5c065c5ed89fa7b68014bbc180f12f1ff4b/web/quality.js). The [current demo comparison](../verification.md#one-hour-demo-wer) uses the new Russian recording and measures both the ranked UI and the isolated decoder.

These are checks of the actual displayed text in a fresh browser profile. The reader includes automatic spelling decisions. Speaker names and timestamps do not enter WER.

| Demo | Reference words | Previous first pass | Ranked first pass | After Improve |
| --- | ---: | ---: | ---: | ---: |
| Russian | 8,541 | 1,652 · 19.34% | 1,633 · 19.12% | 1,559 · 18.25% |
| English | 9,315 | 422 · 4.53% | 415 · 4.46% | 409 · 4.39% |

The SDK before app corrections returned 1,652 → 1,633 errors for Russian and 423 → 416 for English. Direct beam 4 gave 1,611 and 410 respectively. The app also checks for omitted passages against the first transcript. This explains why the displayed results can differ from an isolated model run.

The [archived references](https://github.com/pfrankov/tinyasr-gpu/blob/8becc5c065c5ed89fa7b68014bbc180f12f1ff4b/NOTICE.md#reference-words-for-the-two-demos) come from the corresponding editions of *White Nights* and the spoken chapter transitions. They are book-based references, with possible differences in diction, edition, contractions and hyphenation. The browser scores each version locally and checks both audio and word sequence hashes. The [browser test](https://github.com/pfrankov/tinyasr-gpu/blob/8becc5c065c5ed89fa7b68014bbc180f12f1ff4b/tests/demo-wer.mjs) reads the rendered words and recomputes WER independently with the Python scorer after the first pass, improvement, undo and a manual edit. Personal recordings have no reference.

Chrome, Playwright WebKit and Firefox on the Mac agreed on both displayed scores. On Windows we also reloaded the standalone HTML with the network disabled after saving the models. Both passes, editing and WER worked offline. Cancelling or interrupting a second pass kept the preceding transcript and score. Changing one word in the reference file while keeping the embedded audio digest and file size intact disabled scoring and left playback and export available.

## Downloads

The app already prefetched the word table when a user chose a file. The new table adds 196,608–589,824 bytes to a fresh app download, depending on the language. A direct SDK call now requests the selected table alongside speech. Updating a cached installation replaces the old table and keeps the speech checkpoint. **Improve requires zero additional model bytes.** Deferring Improve-only downloads would save less than the requested 3 MB threshold.

| Language | Speech archive | Word table | Cold SDK weights | Full app model set |
| --- | ---: | ---: | ---: | ---: |
| Russian | 33,400,935 | 983,552 | 34,384,487 | 76,099,788 |
| English | 33,400,935 | 328,192 | 33,729,127 | 71,958,874 |
| Ukrainian | 33,400,935 | 655,872 | 34,056,807 | 79,155,832 |
| German | 32,274,593 | 655,872 | 32,930,465 | 78,029,490 |
| French | 32,274,593 | 328,192 | 32,602,785 | 77,701,810 |

Sizes are bytes. The full app includes both speaker models and search, which work before Improve. Other languages retain their prior first-pass behavior. The single-file SDK grew by 5,745 bytes, to 1,226,922 bytes. Only the demo needs reference data. The hosted app loads the selected reference on demand (87,711 bytes for Russian or 58,163 for English before HTTP compression). The standalone HTML embeds both references compressed.

## Reproduction

Use [these SDK commands](../benchmarks.md#measure-first-pass-ranking) and [the batch commands](../benchmarks.md#measure-the-improve-button). Compare verified inputs, covered duration, file counts, window counts and empty windows before scoring. Each corpus ran through a full warm-up and a second pass requiring an identical prediction digest. The measured WebAssembly SHA-256 values were `acffe69f3049b78d3f28b721c8f59d94c3cd436620094724b8bc81734d1649c4` and `be3931eebfdefa13c0325bf68a5e613d46143b49a59da1b1b734325c0fa50b60` for the previous and ranked Mac builds.

The [input manifests](../optimization/inputs.csv) and [AMI meeting IDs](meetings.csv) identify the original material. See the [source and preparation notes](README.md#data-and-reproduction) for audio, transcripts and licenses. The two additional [FLEURS test splits](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data) use the same revision. Verify the following SHA-256 values before extracting WAVs.

| Locale | test.tsv | audio/test.tar.gz |
| --- | --- | --- |
| de_de | `82fab72c58a347345675c238f2492bb997105a4ab45d69e2a2b34ed29082fa97` | `e86b42dfcdef749926cd92135045f87c25966c09e50d01c401adb04ee7d8628f` |
| fr_fr | `5d06d338b242e00786fcf12c4c92008b9f399d5a5c872c91dca90572e7869c0d` | `d23690e102f373554d1b544cd2ff1e76e4fedeb04953c0b72751a1b7c518cfdd` |
