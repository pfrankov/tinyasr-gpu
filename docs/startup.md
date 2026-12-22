# How long does a one-hour file take?

[All 68 browser sessions](startup-runs.csv) · [Repeat the test](benchmarks.md#measuring-file-startup) · [Download sizes](benchmarks.md#parallel-model-downloads) · [Accuracy](verification.md#one-hour-demo-wer)

The clock starts when Chrome receives the file. It includes any remaining downloads, audio decoding, recognition and speaker labeling. The in-app multiplier measures speech computation alone.

## From file selection to a finished transcript

The picker stays open for 2.5 seconds, giving speech and the word table a head start. A drop has no lead time. The two speaker models start when the app accepts the recording. Both [Russian](../web/example.opus) and [English](../web/example-en.opus) recordings are one hour long.

The first three timings start with an empty model cache. **Saved** measures the full result after reloading the page with the same files in browser storage.

| Device | Audio | Input | Mbit/s | First paragraph | All text | With speakers | Saved |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| M4 Pro | RU | Picker | 100 | 0.92 s | 4.99 s | 5.31 s | 4.37 s |
| M4 Pro | EN | Picker | 100 | 0.77 s | 4.51 s | 5.08 s | 4.22 s |
| M4 Pro | RU | Drop | 100 | 3.53 s | 7.65 s | 7.93 s | 4.49 s |
| M4 Pro | EN | Drop | 100 | 3.48 s | 7.38 s | 7.71 s | 4.32 s |
| M4 Pro | RU | Picker | 40 | 5.87 s | 8.99 s | 12.17 s | 4.35 s |
| M4 Pro | EN | Picker | 1000 | 0.10 s | 4.23 s | 4.24 s | 4.21 s |
| Windows RTX 4090 | RU | Picker | 100 | 1.18 s | 2.38 s | 3.84 s | 1.32 s |
| Windows RTX 4090 | EN | Picker | 100 | 1.14 s | 2.33 s | 3.72 s | 1.31 s |
| Windows RTX 4090 | RU | Drop | 100 | 4.06 s | 5.45 s | 6.44 s | 2.60 s |
| Windows RTX 4090 | EN | Drop | 100 | 4.05 s | 5.39 s | 6.32 s | 2.47 s |
| Windows RTX 4090 | RU | Picker | 40 | 6.79 s | 8.22 s | 11.87 s | 1.32 s |
| Windows RTX 4090 | EN | Picker | 1000 | 0.11 s | 1.39 s | 1.62 s | 1.28 s |

## First search at 100 Mbit/s

The script pastes one word after the picker run. Exact matches appear synchronously. The first semantic result includes both search downloads, verification, indexing and layout. Each column measures elapsed time from the same input event. The last column repeats the query with saved files after a reload.

| Device | Audio | Exact match | With related passages | With saved files |
| --- | --- | ---: | ---: | ---: |
| M4 Pro | RU | 2.5 ms | 1084.9 ms | 60.0 ms |
| M4 Pro | EN | 3.3 ms | 783.7 ms | 31.3 ms |
| Windows RTX 4090 | RU | 4.4 ms | 1120.0 ms | 101.6 ms |
| Windows RTX 4090 | EN | 5.8 ms | 809.5 ms | 54.9 ms |

## Measurement checks

Chrome used WebGPU on both [test machines](verification.md#test-machines). The local test server shared one bandwidth budget across all model responses, with 50 ms before each response. It served the pinned files without extra HTTP compression. Values are medians of three runs per configuration, or two at 1,000 Mbit/s. A public host may compress some files further and has its own latency.

Each cold run requested two files before selection, two for speakers and two only after the first eligible query. Saved runs made zero model requests. The transcript, timestamps and visible speaker labels matched across devices, cache states and transfer speeds, with one reader in Russian and two in English. A second query found the expected passage at 42:30 in Russian and 12:30 in English.
