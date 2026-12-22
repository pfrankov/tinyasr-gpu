# How long does a one-hour file take?

[All 64 sessions](startup-runs.csv) · [Run the timing test](benchmarks.md#measuring-file-startup) · [First pass and Improve on the demo recordings](file-windows.md#timing)

This transfer test uses one hour of *White Nights* in [Russian](../tests/fixtures/white-nights-ru.opus)
and [English](../web/example-en.opus). To isolate file startup, all weight requests share a local
bandwidth limit. The figures do not predict internet latency or the transfer speed of any model host.

## What the timings mean

The clock starts when the browser receives the file. For the file picker,
the test spends three seconds choosing a file. The app can start fetching
weights during that time. A drop has no advance time here. The model
download time is excluded from the speed figure in the app.

- **First** ends when the first paragraph appears.
- **All text** ends when the complete transcript is available.
- **With speakers** includes speaker analysis and the last document update.
- **Search** runs from pasting a phrase until the matching text is highlighted.

All values are medians. The material contains one Russian reader and two English
readers. Each saved-model run reloads the app in the same browser profile.

## Empty model cache

| Device | Language | Selection | Mbit/s | Runs | First | All text | With speakers | Search |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| M4 Pro | ru | Picker | 100 | 4 | 1.03 s | 7.37 s | 8.52 s | 7.9 ms |
| M4 Pro | ru | Drop | 100 | 4 | 3.98 s | 10.19 s | 11.26 s | 5.1 ms |
| M4 Pro | en | Picker | 100 | 2 | 0.84 s | 7.89 s | 10.06 s | 5.8 ms |
| M4 Pro | ru | Picker | 40 | 2 | 6.48 s | 13.23 s | 15.65 s | 11.8 ms |
| M4 Pro | ru | Picker | 1000 | 4 | 0.11 s | 6.21 s | 7.71 s | 9.4 ms |
| Windows RTX 4090 | ru | Picker | 100 | 4 | 1.60 s | 2.72 s | 3.96 s | 6.3 ms |
| Windows RTX 4090 | ru | Drop | 100 | 4 | 4.66 s | 6.01 s | 7.04 s | 8.1 ms |
| Windows RTX 4090 | en | Picker | 100 | 2 | 1.36 s | 2.45 s | 3.82 s | 7.7 ms |
| Windows RTX 4090 | ru | Picker | 40 | 2 | 7.66 s | 8.95 s | 13.49 s | 6.0 ms |
| Windows RTX 4090 | ru | Picker | 1000 | 4 | 0.09 s | 1.30 s | 1.30 s | 6.4 ms |

## Saved models after a reload

| Device | Language | Selection | Mbit/s | Runs | First | All text | With speakers | Search |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| M4 Pro | ru | Picker | 100 | 4 | 0.35 s | 6.58 s | 7.46 s | 6.7 ms |
| M4 Pro | ru | Drop | 100 | 4 | 0.45 s | 6.88 s | 7.87 s | 3.2 ms |
| M4 Pro | en | Picker | 100 | 2 | 0.14 s | 6.75 s | 8.12 s | 6.0 ms |
| M4 Pro | ru | Picker | 40 | 2 | 0.28 s | 7.54 s | 8.53 s | 8.9 ms |
| M4 Pro | ru | Picker | 1000 | 4 | 0.09 s | 7.42 s | 8.62 s | 8.5 ms |
| Windows RTX 4090 | ru | Picker | 100 | 4 | 0.17 s | 1.38 s | 1.43 s | 7.7 ms |
| Windows RTX 4090 | ru | Drop | 100 | 4 | 1.05 s | 2.45 s | 2.55 s | 7.7 ms |
| Windows RTX 4090 | en | Picker | 100 | 2 | 0.12 s | 1.32 s | 1.34 s | 4.8 ms |
| Windows RTX 4090 | ru | Picker | 40 | 2 | 0.17 s | 1.36 s | 1.38 s | 5.8 ms |
| Windows RTX 4090 | ru | Picker | 1000 | 4 | 0.16 s | 1.33 s | 1.34 s | 6.0 ms |

## Recording and checks

The [test machines](verification.md#test-machines) ran the same speaker and
recognition models. The recorded hash covers the transcript and visible
speaker assignments with timestamps. Each input matched across both devices,
all rate limits and both cache states. The test checks five model requests
with an empty cache and zero with saved weights. The app shares decoded
samples across speech and speaker workers. [Search and file timing](web-performance.md)
describe the work after the model data arrives.
