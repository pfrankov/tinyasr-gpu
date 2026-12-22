# First-pass ranking

[How ranking works](README.md) · [Browser demo scores](../verification.md#one-hour-demo-wer) · [Word table sources](../../ranking/README.md)

## Accuracy

This experiment holds the acoustic inputs and reference set fixed. It checks
the ranked first pass against the beam-4 decoder control. See the
[table sweep](word-tables.csv) for the choice of vocabulary size, number
of bits and probes. No references or held-out transcripts enter inference.

| FLEURS test set | Clips | Reference words | Ranked first pass | Beam 4 |
| --- | ---: | ---: | ---: | ---: |
| ru_ru | 775 | 15,105 | 5.991% | 5.806% |
| en_us | 647 | 14,573 | 8.722% | 7.960% |
| uk_ua | 750 | 14,373 | 6.637% | 6.297% |
| de_de | 862 | 18,717 | 8.281% | 7.512% |
| fr_fr | 676 | 17,997 | 9.357% | 8.613% |
| All | 3,710 | 80,765 | 7.880% | 7.303% |

The [full study](first-pass-quality.csv) records word and character counts,
language, input hashes, time in the ranker and changes to individual windows.
Development clips, longer recordings and stress probes have separate groups.
The [production demo WER](../verification.md#one-hour-demo-wer) applies to
the displayed text and the active file settings.

### A separate check on audiobook chapters

The two [LibriSpeech test sets](https://www.openslr.org/12/) cover 177 chapters
and 106,141 words. The [chapter results](first-pass-books.csv) include the
speaker counts, first-pass and review scores and independent transcript digests.

## Time per hour

The [recognition trace](first-pass-runs.csv) covers the same Russian and
English *White Nights* inputs with ranking and a beam-4 control. Group by
device, backend, language and mode. Files and weights are in memory when
timing starts. The [startup trace](first-pass-startup.csv) includes model
transfers. Compare saved-model sessions separately from empty-cache sessions.

## Downloads

| Language | Speech archive | Word table | Cold SDK weights | Full app model set |
| --- | ---: | ---: | ---: | ---: |
| Russian | 33,400,935 | 983,552 | 34,384,487 | 76,099,788 |
| English | 33,400,935 | 328,192 | 33,729,127 | 71,958,874 |
| Ukrainian | 33,400,935 | 655,872 | 34,056,807 | 79,155,832 |
| German | 32,274,593 | 655,872 | 32,930,465 | 78,029,490 |
| French | 32,274,593 | 328,192 | 32,602,785 | 77,701,810 |

Sizes are bytes. The app uses the speech weights, speaker models, search
weights and the word table during normal operation. Improve uses the same files.

## Reproduction

[SDK commands](../benchmarks.md#measure-first-pass-ranking) · [Files and decoding](../benchmarks.md#measure-the-improve-button) · [Training and inputs](README.md#data-and-reproduction)

The [input manifest](../optimization/inputs.csv) covers the joined recordings.
The following hashes identify the two additional FLEURS test sets.

| Locale | test.tsv | audio/test.tar.gz |
| --- | --- | --- |
| de_de | `82fab72c58a347345675c238f2492bb997105a4ab45d69e2a2b34ed29082fa97` | `e86b42dfcdef749926cd92135045f87c25966c09e50d01c401adb04ee7d8628f` |
| fr_fr | `5d06d338b242e00786fcf12c4c92008b9f399d5a5c872c91dca90572e7869c0d` | `d23690e102f373554d1b544cd2ff1e76e4fedeb04953c0b72751a1b7c518cfdd` |
