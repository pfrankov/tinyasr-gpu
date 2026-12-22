# Browser performance on one-hour recordings

[First pass and Improve in Instant Voice to Text](file-windows.md#timing) · [Model transfer](startup.md) · [Benchmark commands](benchmarks.md)

These isolated workload tests use *White Nights* in [Russian](../tests/fixtures/white-nights-ru.opus) and [English](../web/example-en.opus). Results describe the indicated input, model cache and browser. For comparisons with other recognizers, see the [separate native CUDA study](demo-native.md).

## Speech and speakers together

The [SDK measurements](web-runs.csv) start in a warmed, empty page. The first text, the full transcript, and the final result with speaker labels each have their own clock. Speech and speaker work can overlap. Adding their active times would double count time they shared.

### MacBook Pro M4 Pro

| Input | Backend | Runs | First text | All text | With speakers |
| --- | --- | ---: | ---: | ---: | ---: |
| ru · opus | WebGPU | 5 | 49 ms | 3.695 s | 4.293 s |
| en · opus | WebGPU | 5 | 44 ms | 3.681 s | 4.335 s |
| en · mp4 | WebGPU | 5 | 59 ms | 4.039 s | 4.450 s |
| ru · opus | CPU | 2 | 612 ms | 41.841 s | 41.841 s |

### Windows RTX 4090

| Input | Backend | Runs | First text | All text | With speakers |
| --- | --- | ---: | ---: | ---: | ---: |
| ru · opus | WebGPU | 5 | 82 ms | 1.232 s | 1.232 s |
| en · opus | WebGPU | 5 | 73 ms | 1.222 s | 1.222 s |
| en · mp4 | WebGPU | 5 | 97 ms | 2.831 s | 2.844 s |
| ru · opus | CPU | 2 | 1259 ms | 53.372 s | 53.372 s |

## Model time and complete SDK calls

The SDK reports active ASR time separately from complete call time, which
includes the frontend and delivery of the result. All entries below use the
speech-only API. CPU and GPU results are separate. The file and module
digests in the CSV let you check the input and implementation before comparing runs.

| Device | Language | Backend | Runs | Median model | Median call |
| --- | --- | --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | ru | WebGPU | 5 | 3.147 s | 3.167 s |
| MacBook Pro M4 Pro | en | WebGPU | 5 | 3.182 s | 3.204 s |
| MacBook Pro M4 Pro | ru | CPU | 2 | 37.748 s | 37.781 s |
| Windows RTX 4090 | ru | WebGPU | 5 | 0.597 s | 1.152 s |
| Windows RTX 4090 | en | WebGPU | 5 | 0.557 s | 1.101 s |
| Windows RTX 4090 | ru | CPU | 2 | 48.953 s | 49.043 s |

## Time to readable text in Instant Voice to Text

The [app sessions](web-ui.csv) include UI work. The table uses the first
click on the example without a focus delay. Each row is the median of
three runs. The file also records repeat calls and a 1.5 s focus interval.

| Device | Language | First paragraph | Seven paragraphs | Full text | Ready |
| --- | --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | en | 0.262 s | 0.399 s | 4.141 s | 4.644 s |
| MacBook Pro M4 Pro | ru | 0.271 s | 0.448 s | 4.029 s | 4.465 s |
| Windows RTX 4090 | en | 0.925 s | 1.338 s | 2.546 s | 2.779 s |
| Windows RTX 4090 | ru | 0.926 s | 1.595 s | 2.568 s | 2.820 s |

## Unified search

The single field shows literal hits immediately and adds related passages in playback order. With an empty cache, the [first lookup](startup.md) includes the model transfer. With a saved model, focusing the field can start indexing while you type. If the download fails, you can still navigate all literal hits.

The [warm samples](web-search.csv) cover 95 Russian or 90 English queries in
each of two series per device. The [first-query samples](web-search-start.csv)
start a new worker with saved model files. The last column uses only the
runs with no delay between focus and typing. All values are milliseconds.

| Device | Language | Warm median | Warm p95 | First query median |
| --- | --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | ru | 0.4 | 0.9 | 51.5 |
| MacBook Pro M4 Pro | en | 0.5 | 1.5 | 22.8 |
| Windows RTX 4090 | ru | 0.8 | 2.9 | 85.2 |
| Windows RTX 4090 | en | 1.0 | 4.3 | 40.0 |

### Reproduction and limits

Use the [search runner](benchmarks.md#transcript-search) and [workload checks](../tests/speaker-report.test.mjs). Timings depend on the GPU, the speech and speaker workload, the number of paragraphs and the query. The latency data verifies the expected first match on these inputs. It does not measure recall on an arbitrary collection.
