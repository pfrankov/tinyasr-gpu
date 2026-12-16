# Reproduction protocol

## What the timer includes

Each run starts after an accelerator synchronization and ends after the final JSONL file
is closed. The file path enumerates, opens, decodes and splits the input again
on each cycle. It includes host-to-device transfer, computation, ordering and
serialization. The output is flushed and linked atomically in its destination
directory. There is no fsync or network in the measurement.

The benchmark validates a prepared corpus and reads the list of expected files
before measuring. It checks names, order, durations and a SHA-256 digest after
each run. Setup, a complete initial pass, archive preparation, output checks,
scoring and report writing are outside the measured intervals. The first call
can compile GPU kernels. Cached compiler artifacts can affect initialization.

In GPU-resident mode, preparation reads the same inputs once, sorts clips,
pads each encoder batch and uploads only the waveform and lengths. It keeps
the input queue in memory. The upload budget is half the configured allocator
limit, capped at 3 GiB. See `preparation.uploaded_bytes` and
`preparation.read_cut_upload_s` for actual values. Use ordinary file mode for
a queue that exceeds the budget. The recognizer recomputes the log mel
features, encoder, projection, decoder and text on each pass.

The throughput numerator is the sum of durations of source files with nonempty
text. It includes the original pauses and any empty clips in an otherwise
nonempty file. A file with no text contributes zero. This measure describes
file throughput. It cannot establish how much speech was correctly recognized.
Padding is excluded. Empty files, empty
clips and their time ranges are recorded. With `--strict`, measured runs must
have nonempty files and clips, and the same output hash across repeats. The
long-form cases enforce these checks. With one cycle per run, versions 0.3.0 and up
require strict runs to match the initial output. The CLI reports
`initial_matches_measured` for this comparison and uses null for unequal
cycle counts. Some archived runs predate that field. Their individual
hashes allow the same check. FLEURS contains some cuts with empty
text, so it is scored on all complete utterances, including any omissions.

## Reference runs

The [Apple Silicon guide](apple.md) records the Metal and hybrid results.
The Mac tests use a single complete pass per measured run. Fast WAV uses 11
timed runs. Other long-form cases use three. The file and resident cases
within each profile use the same grouping. Both devices repeat each
FLEURS split once after the initial pass. The
quality field scores the initial output. The reference check also verifies
the hash of every measured output.

### NVIDIA CUDA

The original 0.1.0 NVIDIA reports were measured on one RTX 3090 with a 350 W power limit,
a Core i9-11900K, Linux x86-64, CPython 3.12.13 and driver 595.91.07. Inputs
and output used local tmpfs. Every long-form row used one warm-up pass followed
by three timed runs of six corpus passes each. No other compute process was
observed on the GPU during these timed runs.

| Mode | Seconds per measured run | Combined time | Audio hours | Speed |
|---|---|---:|---:|---:|
| [WAV files](../benchmarks/wav.json) | 16.25, 16.10, 16.15 | 48.501 s | 163.228 | 12,116× |
| [Resident PCM](../benchmarks/resident.json) | 15.63, 15.67, 15.69 | 46.992 s | 163.228 | 12,505× |

For the combined rate, divide the sum of audio seconds by the sum of measured
wall seconds. Divide by 60 for audio hours per minute or multiply by 24 for
a daily projection. Throughput on a folder of unrelated short utterances can
differ substantially. A real-time latency guarantee needs a separate test.

On NVIDIA the optional `--monitor` samples the visible card via NVML approximately every
100 ms. The summary includes only samples in measured runs. A busy percentage
is the fraction of time one or more kernels ran on the card. Other processes
can contribute. The concurrent process count is null when NVML cannot identify the current
process, for example in a container with a different PID namespace. Time windows shorter than
one sampling interval may have no sample. The reference reports use the same
fields from an external NVML sampler. The model timing does not require NVML.

## Data

- [Balalaika-longform test](https://huggingface.co/datasets/lab260/Balalaika-longform/tree/96a1abc07caf80703e4dc0578aadb4e43811398d/data/test)
  contains 193 stereo FLAC recordings at 44.1 or 48 kHz. The WAV command
  averages channels in float32, uses a streaming SoXR MQ converter and writes
  522,328,753 mono PCM16 samples at 16 kHz. The encoder processed 2,600 clips
  per pass. The Mac throughput cases cover 7,800 measured clips each. Each
  NVIDIA throughput case covers 46,800 measured clips. Its primary reference is machine
  generated. `machine_reference_disagreement` quantifies transcript differences
  against that ASR system. See the [dataset card](https://huggingface.co/datasets/lab260/Balalaika-longform#licensing-and-attribution)
  for credits, processing and source licenses.
- [Google FLEURS, ru_ru](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/ru_ru)
  is checked against its reference text. The [test split](../benchmarks/test.json)
  has 775 files and 950 edits in 15,105 words. The NVIDIA [dev split](../benchmarks/dev.json)
  has 356 files and 382 edits in 6,501 words. All files returned text.
  The two splits had 10 of 861 and 6 of 389 clips with no emitted text.
  Word error rate sums word-level Levenshtein distances per file and divides by
  reference words. Normalization uses NFKC, lowercase and ё → е. Punctuation
  separates words. Numbers remain as written. The score does not describe
  accuracy on overlapping talk, music or noisy voice chats.

## Running a CUDA case manually

```bash
tinyasr-cuda corpus balalaika-wav data/balalaika-wav
tinyasr-cuda verify data/balalaika-wav
tinyasr-cuda bench data/balalaika-wav runs/wav --repeat 3 --cycles 6 --strict --monitor
tinyasr-cuda bench data/balalaika-wav runs/resident --repeat 3 --cycles 6 --strict --monitor --preload-pcm
python reproduce.py --case wav --check-only
python reproduce.py --case resident --check-only
```

With a prepared dataset directory, `bench` checks the manifest, times its
`audio/` subdirectory and scores `initial.jsonl`. A regular folder or a single
audio path also works without annotations. For direct stereo FLAC, use
`tinyasr-cuda corpus balalaika-flac data/balalaika-flac` and point `bench` there.
Throughput then includes FLAC decoding and resampling.

```bash
tinyasr-cuda corpus fleurs-test data/fleurs-test
tinyasr-cuda bench data/fleurs-test runs/test --repeat 1
tinyasr-cuda score data/fleurs-test/references.tsv runs/test/initial.jsonl
tinyasr-cuda compare runs/test/initial.jsonl runs/test/run-01.jsonl
```

Score and compare expect one pass. Each file must have exactly one prediction.
Running `python reproduce.py --offline` requires the checkpoint and either
the prepared data or the cached pinned archives. Use `--cache DIR` to select
their location. A partial archive, a changed checkpoint or an existing output
directory produces an error.

### Apple Silicon

Use the [standard Mac commands](apple.md) or the [offline profiles](performance.md).
The same file and score contracts apply. Both device and profile determine
the reference directory. The two offline profiles record source samples
and valid feature frames. Compare the latter with `full_rate_mel_frames`.
A faster feature schedule still counts the real duration of the original
source files. Always give its word error rate alongside speed.
`--check-only` needs the prepared dataset, JSONL files and summaries.
It does not load either accelerator runtime. An existing reference from
another architecture may have different prepared audio bytes.

## Interpreting differences

File mode can group the tail of one cycle with the next. GPU-resident mode
preserves the single-pass grouping. FP16 rounding near a token decision can
change a few words when batch shapes change. The two modes therefore have
separate multi-cycle hashes and the same single-pass hash on NVIDIA. Compare like
groupings. Cross-platform resampling can differ by one PCM unit on some
samples. A hash mismatch first warrants checking `audio_sha256`, the versions
and the exact configuration. Matching word error rates alone cannot establish
identical text.

## Implementation and tests

The pinned checkpoint is verified before unpacking its quantized tensors to
FP16. The Russian slot uses 2,080 candidate symbols and five duration classes.
On NVIDIA a CUDA graph executes 16 decoder steps at a time. Triton fuses sparse mel
filtering, attention bias and softmax, activation and pointwise projections.
NVRTC compiles depthwise convolutions through the pinned PyTorch
`torch.cuda._compile_kernel` interface. This is a private PyTorch API.
Different versions or other GPU families require requalification.

```bash
python -m unittest discover -s tests
python tests/gpu_smoke.py data/fleurs-test/audio --device cuda
```

The GPU smoke test checks normalized and PCM16 input, output ordering, partial
batches, stream reset, channel isolation and independence from transport block
sizes. The cross-device streaming API in `tinyasr_cuda.backend.stream_for` accepts float32
arrays shaped as channels by samples. It preserves state between pushes and
flushes on finish. Reset before another session. The implementation uses
greedy decoding, with no second pass, diarization or separate VAD.
