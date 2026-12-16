# TinyASR RU on CUDA and Apple Silicon

Transcribe Russian speech from recordings or a stream of 16 kHz audio samples.
This independent port of [TinyASR](https://github.com/dkaraush/tinyasr/tree/fe093cb214523821999dc66caca0a5ba0d87c07e)
runs a Zipformer encoder and a greedy TDT decoder with an LSTM.
The same verified multilingual checkpoint supplies the Russian language slot
on every device. Inference is local.

[Инструкция на русском](docs/ru.md) · [Apple Silicon](docs/apple.md) · [Fast profiles](docs/performance.md) · [Benchmark protocol](docs/benchmark.md) · [Credits](NOTICE.md)

**On one M4 Pro, `--profile fast` averaged 5,942× over 60.43 s.** Each of 11
timed passes processed 9.068 hours of WAV in 5.46–5.53 s after warm-up.
With PCM already packed in memory the same profile reached 6,248× in
three passes. It uses fewer feature frames. Russian
FLEURS test WER rose from 6.28% with `--profile full-rate` to 8.04% with
`fast`. Use the default for streaming. See [measurements and limitations](docs/performance.md).

| Device | Where recognition runs | Default |
|---|---|---|
| `metal` | MLX and custom Metal kernels on the GPU | Native Apple Silicon |
| `metal-ane` | Core ML embedding in standard mode or middle encoder stacks in the new profiles, Metal elsewhere | Explicit choice on Apple Silicon |
| `cuda` | PyTorch, Triton and CUDA graphs on one NVIDIA GPU | Linux x86-64 |

There is no CPU-only recognizer. The CPU handles file I/O, audio conversion,
quiet cuts, scheduling and serialization. Hybrid mode requests CPU and Neural
Engine for the selected stage and checks Apple's compute plan. See the [placement checks](docs/apple.md).

## Install from source

Use CPython 3.12 in a virtual environment. Docker is optional. Run the commands
from the extracted source tree. Choose the lock for your operating system.

### Mac

Use a native arm64 Python on Apple Silicon with macOS 15 or later.
The reference machine ran macOS 27.3. No PyTorch or CUDA installation is needed.

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --only-binary=:all: --require-hashes -r requirements-macos.lock
python -m pip install --no-deps --no-build-isolation .
tinyasr-ru fetch
tinyasr-ru transcribe sample.wav transcript.txt
tinyasr-ru transcribe sample.wav hybrid.txt --device metal-ane
tinyasr-ru transcribe recordings/ fast.jsonl --profile fast
tinyasr-ru bench recordings/ runs/fast --profile fast --repeat 11 --monitor
```

For `transcribe` and `bench`, either `--profile fast` or `--profile full-rate`
selects `metal-ane`. Both require clips up to 16 s and compile Core ML programs
once per profile and cache key. The first call can take over a minute.

### Linux

Use glibc Linux x86-64 with Python headers, a C compiler and an NVIDIA driver
supporting CUDA 12.8. The lock supplies the CUDA runtime, PyTorch 2.9.1 and
Triton 3.5.1. Allow roughly 20 GiB for packages, caches and benchmark data.
Select the card with `CUDA_VISIBLE_DEVICES`. Only the first visible card is used.

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --only-binary=:all: --require-hashes -r requirements.lock
python -m pip install --no-deps --no-build-isolation .
tinyasr-ru fetch
tinyasr-ru transcribe sample.wav transcript.txt
```

The distribution retains its original name `tinyasr-cuda-ru`. Both `tinyasr-ru`
and `tinyasr-cuda` start the same CLI. Fetch verifies the compressed archive
and the extracted model under `$XDG_CACHE_HOME/tinyasr-cuda-ru` or
`~/.cache/tinyasr-cuda-ru`. Use `--model PATH` on fetch and recognition
commands to choose another location for the pinned checkpoint.

## Transcribe and stream

```bash
tinyasr-ru transcribe recording.m4a transcript.txt
tinyasr-ru transcribe recordings/ transcripts.jsonl
tinyasr-ru stream sample.wav stream.jsonl
tinyasr-ru bench recordings/ runs/custom --repeat 3 --monitor
```

- File mode accepts mono or stereo WAV and FLAC at 8–96 kHz, at least 160 ms.
  Directories are scanned recursively for WAV and FLAC. JSONL preserves sorted
  path order. Rows include `file`, `duration_s`, `text` and `empty_ranges_s`.
  Plain text accepts one recording. Existing output paths are protected.
- Quiet cuts keep every sample. The default clip limit is 16 s. Resets can
  affect words near cuts.
- Streaming replays a 16 kHz mono file in 20 ms blocks at full speed. It keeps
  encoder and decoder state. JSONL `emissions` include audio time at emission.
  These times describe the input received so far. Word alignment is unavailable.
- The two recognition commands also accept one M4A if `ffmpeg` is on PATH.
  A private temporary WAV is removed on exit. The CLI reports conversion
  in `ffmpeg_s`, model setup in `setup_s` and recognition in `sec`.
  `total_s` includes those stages and output writing, excluding interpreter and
  runtime import time. For `bench`, supply prepared WAV or FLAC.

## Throughput and accuracy

| Device and timed input | Audio hours/min | Audio hours/hour | Audio hours/day | System GPU busy |
|---|---:|---:|---:|---:|
| M4 Pro · fast [WAV](benchmarks/metal-ane/fast/wav.json) | 99.0 | 5,942 | 142,619 | 94.1% |
| M4 Pro · fast [resident PCM](benchmarks/metal-ane/fast/resident.json) | 104.1 | 6,248 | 149,952 | 94.0% |
| M4 Pro · full-rate [WAV](benchmarks/metal-ane/full-rate/wav.json) | 38.6 | 2,316 | 55,594 | 91.5% |
| M4 Pro · Metal [WAV](benchmarks/metal/wav.json) | 32.5 | 1,948 | 46,756 | 96.3% |
| M4 Pro · Metal [resident PCM](benchmarks/metal/resident.json) | 28.0 | 1,678 | 40,279 | 93.4% |
| M4 Pro · Metal + ANE [WAV](benchmarks/metal-ane/wav.json) | 35.5 | 2,133 | 51,191 | 97.9% |
| M4 Pro · Metal + ANE [resident PCM](benchmarks/metal-ane/resident.json) | 29.3 | 1,757 | 42,160 | 86.4% |
| RTX 3090 [WAV](benchmarks/wav.json) | 201.9 | 12,116 | 290,775 | 96.2% |
| RTX 3090 [resident PCM](benchmarks/resident.json) | 208.4 | 12,505 | 300,115 | 98.9% |

Each pass processes the same 193 Russian recordings in
[Balalaika-longform test](https://huggingface.co/datasets/lab260/Balalaika-longform/tree/96a1abc07caf80703e4dc0578aadb4e43811398d/data/test),
9.068 hours of distinct audio. Mac results use local storage, 11 timed
passes for fast WAV and three per other row. Standard Metal and Metal + ANE
rows are from 0.2.0. The new profiles ran on 0.3.0 with the 0.3.1 defaults,
except fast resident PCM which ran on 0.3.1. NVIDIA rows use 18 timed
passes per row from the 0.1.0 release on a memory-backed filesystem.
Queue sizes, hardware and timing conditions differ. GPU counters cover the whole device.

Rates count the full duration of each file with any text, including pauses.
They divide that duration by the measured time after setup
and one complete warm-up pass. The daily rate extrapolates a continuously
supplied queue. Resident PCM moves reading, splitting and packing outside
the timed passes. Features, encoder states, tokens and text are computed
again every time. Single-file latency and live streaming differ from these rates.

| Russian FLEURS word error rate | Test · 775 files | Dev · 356 files |
|---|---:|---:|
| M4 Pro · fast | [8.04%](benchmarks/metal-ane/fast/test.json) | [7.29%](benchmarks/metal-ane/fast/dev.json) |
| M4 Pro · full-rate | [6.28%](benchmarks/metal-ane/full-rate/test.json) | [5.83%](benchmarks/metal-ane/full-rate/dev.json) |
| M4 Pro · Metal | [6.29%](benchmarks/metal/test.json) | [5.83%](benchmarks/metal/dev.json) |
| M4 Pro · Metal + ANE | [6.29%](benchmarks/metal-ane/test.json) | [5.88%](benchmarks/metal-ane/dev.json) |
| RTX 3090 · 0.1.0 | [6.29%](benchmarks/test.json) | [5.88%](benchmarks/dev.json) |

Version 0.3.1 raises the fast decoder group size from 384 to 768. This
preserved all reference transcripts. A [larger window](docs/performance.md)
also reached 6,014× in three WAV passes with some different token decisions.
The reference configuration favors the longer measurement and identical text.

## Reproduce

```bash
python reproduce.py --monitor
python reproduce.py --check-only
```

For the fastest Mac run add `--profile fast --runs runs/fast` to both commands.
For the standard hybrid configuration append
`--device metal-ane --runs runs/hybrid`. The first command prepares the
pinned datasets and runs four cases. The second verifies an existing run
without downloads or inference. Use `--case wav`, `resident`, `test` or
`dev` for one case. Choose a fresh output directory for another measurement.

The [protocol](docs/benchmark.md) explains hashes, grouping, offline operation
and limitations. Scores and text can change with hardware, software versions,
batch shapes and segmentation. A hash mismatch fails the reference check.

## License

[GPL-3.0-or-later](LICENSE). The [upstream license](https://github.com/dkaraush/tinyasr/blob/fe093cb214523821999dc66caca0a5ba0d87c07e/README.md#license)
also covers the original model files. Weights, data and vendor runtime libraries
are obtained separately.
