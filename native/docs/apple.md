# Apple Silicon

Use the [Mac installation steps](../README.md) with CPython 3.12 arm64.
The pinned wheels cover macOS 15 and later. The measurements below are from
one Apple M4 Pro with a 20-core GPU, 48 GiB of unified memory, macOS 27.3,
MLX 0.32.5 and Core ML Tools 9.0. Other chips and OS releases need a local check.

## Offline profiles

See [fast and full-rate](performance.md) for the M4 Pro runs, WER, cache,
pipeline and profile-specific commands. The rest of this page describes
`--profile standard`, the default. Its reference runs are from 0.2.0.

## Choosing the device

- `metal` is the default Mac path. It starts quickly and keeps live-stream
  updates on the GPU. Use it for individual recordings or interactive use.
- `metal-ane` shifts the convolutional embedding to a fixed-shape Core ML
  program. This improved throughput on a warm queue of long recordings here.
  Model conversion and compilation add startup time. A live stream may run
  more slowly because the embedding has to finish before each update.

```bash
tinyasr-ru transcribe recording.m4a metal.txt --device metal
tinyasr-ru transcribe recording.m4a hybrid.txt --device metal-ane
tinyasr-ru stream mono16k.wav online.jsonl --device metal
tinyasr-ru bench recordings/ runs/mac --device metal-ane --repeat 3 --monitor
```

A single M4A uses the first audio track through FFmpeg. Use prepared WAV for
repeatable comparisons. Conversion time appears separately on recognition
commands. The stream command converts the entire M4A before replay starts.

## What runs where

The shared checkpoint reader verifies the model and expands its original
quantized tensors into FP16 weights. The Mac port uses the Russian slot,
all 2,080 candidate symbols, five duration classes and all six Zipformer
stacks. No secondary transcript or token cache is involved.

- MLX dispatches FFT, convolutions and matrix multiplies on the Metal GPU.
  [Custom Metal kernels](https://ml-explore.github.io/mlx/build/html/dev/custom_metal_kernels.html)
  handle waveform framing, power and sparse mel accumulation, relative-position
  softmax, normalization, causal and local convolutions, TDT selection and
  LSTM state. See [the kernels](../tinyasr_cuda/apple/kernels.py) and
  [decoder](../tinyasr_cuda/apple/decoder.py).
- The [hybrid path](../tinyasr_cuda/apple/ane.py) puts time along the contiguous
  axis of the Core ML graph and rounds embedding width to a multiple of 32.
  It masks padded frames before the depthwise convolution and uses a stable
  softplus identity. A worker runs Core ML while the GPU processes prior batches.
  Features, the rest of the encoder and the decoder stay on Metal.
- Apple’s [CPU and Neural Engine setting](https://developer.apple.com/documentation/coreml/mlcomputeunits/cpuandneuralengine)
  allows both devices for this graph. The program inspects the
  [preferred device](https://developer.apple.com/documentation/coreml/mlcomputeplan-1w21n/deviceusage/preferred)
  of each operation and fails if no convolution prefers the Neural Engine.
  On the reference Mac all seven convolutions and all 46 nonconstant operations
  in this embedding preferred the Neural Engine. The compute plan describes
  scheduling preferences. It cannot certify placement of every call or give
  an ANE utilization percentage.
- System GPU monitoring samples the graphics driver's device utilization
  counter roughly four times a second. Other apps can contribute. If the
  counter is unavailable, run without `--monitor`. No privileged access is needed.

## Reproducible measurements

```bash
python reproduce.py --device metal --runs runs/metal --monitor
python reproduce.py --device metal-ane --runs runs/hybrid --monitor
python reproduce.py --device metal --runs runs/metal --check-only
python reproduce.py --device metal-ane --runs runs/hybrid --check-only
```

Each long-form row has one initial pass and three timed passes over 9.068 h
of prepared audio. No audio duration is added for padding. Each pass reads
193 recordings, covers 2,600 clips and writes one ordered JSONL record per
recording. Each FLEURS split has one initial and one measured pass.
See the [shared protocol](benchmark.md) for precise timing boundaries.

| Mode | Timed passes in seconds | Total | Audio hours/hour | MLX peak |
|---|---|---:|---:|---:|
| Metal [WAV](../benchmarks/metal/wav.json) | 17.367, 16.263, 16.641 | 50.271 s | 1,948 | 1,250 MiB |
| Metal [resident PCM](../benchmarks/metal/resident.json) | 21.218, 19.038, 18.099 | 58.355 s | 1,678 | 2,248 MiB |
| Metal + ANE [WAV](../benchmarks/metal-ane/wav.json) | 15.533, 15.398, 14.985 | 45.916 s | 2,133 | 1,224 MiB |
| Metal + ANE [resident PCM](../benchmarks/metal-ane/resident.json) | 18.235, 18.092, 19.424 | 55.751 s | 1,757 | 2,390 MiB |

Preloading PCM did not improve either three-pass result on this Mac.
All four modes completed every clip. Within each device, file and resident
output hashes matched. The individual runs show how much speeds varied.

The peak is the highest MLX allocator reading in a timed run. Core ML,
Python, audio buffers and other processes may use additional unified memory.
The default MLX allocation target is 32% of its recommended working set,
with a cache cap of 2 GiB. This is a soft budget. Use a smaller `--batch`
or `--seconds` if needed. The reference profile uses 8 clips, 128 padded
seconds per encoder call, 192 decoder slots, a 768-clip sort window and
four audio readers. The defaults are independent of CUDA settings.

## Live audio API

```python
import soundfile as sf
from tinyasr_cuda.backend import initialize, stream_for
from tinyasr_cuda.weights import PATH

device = "metal"
initialize(device)
stream = stream_for(device, PATH)
with sf.SoundFile("mono16k.wav") as audio:
    assert audio.samplerate == 16000 and audio.channels == 1
    for block in audio.blocks(blocksize=320, dtype="float32"):
        for (piece,) in stream.push(block[None, :]):
            print(piece, end="", flush=True)
for (piece,) in stream.finish():
    print(piece, end="", flush=True)
stream.reset()
```

Each row is one independent stream. Input block sizes can vary. The internal
advance is 320 ms. The first update needs 7,320 source samples plus reflected
left context. Empty updates are normal. The replay report separates the audio
time of the first emission from the elapsed processing time to that emission.
It processes available data immediately. Live latency depends on when speech
begins and when the recognizer emits a token.

The [upstream streaming decoder](https://github.com/dkaraush/tinyasr/blob/fe093cb214523821999dc66caca0a5ba0d87c07e/src/model.rs#L2288-L2295)
appends one second of silence at the end. Both backends follow this rule.
The final updates count toward processing time. Their emission time is capped
at the original recording duration. Synthetic silence adds no audio hours.

### Time the same stream repeatedly

```bash
python examples/stream_latency.py mono16k.wav --device metal --repeat 3
python examples/stream_latency.py mono16k.wav --device metal-ane --repeat 3
```

The [example](../examples/stream_latency.py) runs an initial pass, then resets
the model state between timed passes. It verifies nonempty, byte-identical
text. The initial pass may compile kernels. The example reports total replay
time and p50/p95 milliseconds for calls that advanced the model. These
percentiles exclude buffering-only calls and the final flush. Replay time
includes both. An M4A is converted once before the passes.

## Local checks

```bash
python -m unittest discover -s tests
python tests/gpu_smoke.py data/fleurs-test/audio --device metal
python tests/gpu_smoke.py data/fleurs-test/audio --device metal-ane
python tests/gpu_smoke.py data/fleurs-test/audio --profile fast
python tests/gpu_smoke.py data/fleurs-test/audio --profile full-rate
```

Kernel tests exercise real Metal including large LSTM values, a blank token,
zero-duration emissions, masked history and the PCM16 path. The integration
checks also exercise a partial batch and two independent live channels.
A compiled plan with no Neural Engine convolution, a missing Metal device
or a non-finite decoder state produces an error.
