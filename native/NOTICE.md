# Source and data credits

This is an independent CUDA and Apple Silicon implementation for the Russian language slot of
[dkaraush/tinyasr](https://github.com/dkaraush/tinyasr/tree/fe093cb214523821999dc66caca0a5ba0d87c07e).
The upstream Rust library and model files are [GPL-3.0-or-later](https://github.com/dkaraush/tinyasr/blob/fe093cb214523821999dc66caca0a5ba0d87c07e/README.md#license).
The source in this distribution uses the same license. See [LICENSE](LICENSE).
There is no warranty. This project is independent of the upstream maintainers.

The port dated 2026-12-16 replaces execution of the upstream Rust recognizer with
a Python reader for TZF3, FP16 inference, GPU kernels and a greedy Russian
decoder. It adds file batching, streaming, benchmarking and reproducibility
checks. Version 0.2.0 adds [MLX](https://github.com/ml-explore/mlx) with
custom Metal kernels and a convolutional graph built with
[Core ML Tools](https://github.com/apple/coremltools). The NVIDIA build uses
PyTorch and Triton. Optional M4A conversion invokes the local FFmpeg command.
The program verifies the original checkpoint bytes. It does not redistribute
the weights, vendor runtimes, FFmpeg, speech recordings or reference texts.

Running the optional dataset commands downloads third-party data. Keep the
dataset revisions with published results and respect each source's terms.

- [Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd)
  is provided under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  See [Conneau et al., FLEURS](https://arxiv.org/abs/2205.12446).
- [lab260/Balalaika-longform](https://huggingface.co/datasets/lab260/Balalaika-longform/tree/96a1abc07caf80703e4dc0578aadb4e43811398d)
  retains the original recording licenses. Preserve attribution, links and
  processing information if sharing recordings. The preparation command saves
  source metadata locally. The primary transcripts come from GigaAM-v3-e2e-CTC.
  They are useful for measuring disagreement between recognizers.

## Apple kernels in 0.3.0

[tiles.py](tinyasr_cuda/apple/tiles.py) uses the SIMD-group lane mapping from
[MLX 0.32.5](https://github.com/ml-explore/mlx/blob/v0.32.5/mlx/backend/metal/kernels/steel/gemm/mma.h)
by Apple, copyright 2024. The following notice applies to that material.

```text
MIT License

Copyright © 2023 Apple Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
