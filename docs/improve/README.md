# Improve a transcript

[Try the app](https://pfrankov.github.io/tinyasr-gpu/) · [Browser results](../verification.md#one-hour-demo-wer) · [Native CUDA timings](../demo-native.md) · [Reproduce](../benchmarks.md#measure-the-improve-button) · [Scenarios](scenarios.ru.md)

## What Improve does

Improve processes the complete recording again, including the words at the
start of the file. The review can extend a quiet cut up to 24 seconds, use
speaker turns to place it, and consider up to five candidate paths. It stops
examining distant candidates early. It rechecks selected joins with a greedy
decoder. The first transcript stays available during the review and is
restored if you cancel. Manual corrections are preserved.

The same weight files power both passes. [The window study](../file-windows.md)
reports errors near cuts, substitutions elsewhere, memory and click latency.

## Accuracy checks

The [audio preparation study](quality.csv) isolates gain adjustment on quiet
windows and protection against missing speech. It covers 9,464 recordings and
243,066 reference words. The three tested conditions are the initial greedy
transcript, a beam-4 audio review, and that review with missing-speech
protection. The last condition selected 15 of 12,882 first-pass windows.
Word edits totaled 17,939, 16,665 and 16,618 respectively. Those are
controlled decoder settings. Use the [demo report](../verification.md#one-hour-demo-wer)
for the two hour-long books in the app.

## Beam widths and boundaries

The [beam-width study](beam-widths.csv) covers the same six uploads with
different combinations of full-pass and join search. One full run uses
61,638 reference words. Values below are medians per file summed across
the six files, with time in seconds.

| Full beam | Boundary beam | Edits | WER | M4 Pro model | M4 Pro click | RTX 4090 model | RTX 4090 click |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 1 | 4,958 | 8.044% | 42.37 | 44.06 | 11.72 | 18.84 |
| 5 | 1 | 4,878 | 7.914% | 58.48 | 60.08 | 22.27 | 29.59 |
| 5 | 2 | 4,881 | 7.919% | 60.08 | 61.78 | 23.38 | 35.17 |

The 5 + 1 setting has the lowest pooled WER on these inputs. The application
offers one Improve button. The [boundary measurements](boundaries.csv) list
the checks by language and click. For feature and decoder costs, see
[feature extraction](features.csv), [CPU batches](cpu.csv) and [complete
beam-4 calls](runs.csv).

## Limits

The [normalization and scorer](../../native/tinyasr_cuda/score.py) use the
entire reference. Extra context can still change a correct word into an error.
The examples are narrated books. The [broader window study](../file-windows.md)
also covers meetings with overlapping voices.
