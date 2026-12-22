# TinyASR RU on CUDA and Apple Silicon

Transcribe Russian speech from recordings or a stream of 16 kHz audio samples.
This independent port of [TinyASR](https://github.com/dkaraush/tinyasr/tree/fe093cb214523821999dc66caca0a5ba0d87c07e)
runs a Zipformer encoder and a greedy TDT decoder with an LSTM.
The same verified multilingual checkpoint supplies the Russian language slot
on every device. Inference is local.

[Инструкция на русском](docs/ru.md) · [Apple Silicon](docs/apple.md) · [Fast profiles](docs/performance.md) · [Benchmark protocol](docs/benchmark.md) · [Credits](NOTICE.md)

For live audio, use the standard profile. For offline queues on a Mac, choose
`full-rate` to preserve the 10 ms frame spacing or `fast` for a sparser schedule.
The [profile guide](docs/performance.md) explains how to check accuracy on your material.

| Device | Where recognition runs | Default |
|---|---|---|
| `metal` | MLX and custom Metal kernels on the GPU | Native Apple Silicon |
| `metal-ane` | Core ML embedding in standard mode or middle encoder stacks in the offline profiles, Metal elsewhere | Explicit choice on Apple Silicon |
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

**24,010× peak and 23,103× median** on a single RTX 4090 with CUDA in WSL2.
This [encoder and decoder test](https://github.com/pfrankov/tinyasr-gpu/blob/main/docs/cuda-compute.json)
uses acoustic features prepared from one Russian hour. It measures seven full
passes and checks the text of every segment. [Run the model test](https://github.com/pfrankov/tinyasr-gpu/blob/main/docs/benchmarks.md#model-only).

The queue benchmark below measures complete recordings, including feature
extraction. It reports seconds of nonempty audio per second of elapsed time
after warm-up. Each pass reads 193 recordings from
[Balalaika-longform](https://huggingface.co/datasets/lab260/Balalaika-longform/tree/96a1abc07caf80703e4dc0578aadb4e43811398d/data/test).
Resident PCM moves reading, splitting and packing outside the timer.
Both modes compute acoustic features and decode the full text on each pass.

See [file, stream and corpus measurements](https://github.com/pfrankov/tinyasr-gpu/tree/main/docs/optimization)
for end-to-end timing and error counts by input type.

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
