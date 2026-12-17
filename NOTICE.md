# Sources and licensing

TinyASR GPU is distributed under [GPL-3.0-or-later](LICENSE), without warranty.
It is independent of the upstream maintainers.

## Recognizer and models

The Rust and WebAssembly engines use the Zipformer2 and Zapformer checkpoints
from [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr/tree/fe093cb214523821999dc66caca0a5ba0d87c07e).
The [upstream license](https://github.com/dkaraush/tinyasr/blob/fe093cb214523821999dc66caca0a5ba0d87c07e/README.md#license)
covers the code and model files under GPL-3.0-or-later.

On 2026-12-16 we adapted the [filter bank](https://github.com/dkaraush/tinyasr/blob/fe093cb214523821999dc66caca0a5ba0d87c07e/src/fbank.rs)
for four-frame SIMD processing. The checkpoint parser, language masking,
decoder, position bases and computation graphs draw on the upstream
[model](https://github.com/dkaraush/tinyasr/blob/fe093cb214523821999dc66caca0a5ba0d87c07e/src/model.rs)
and [Zapformer](https://github.com/dkaraush/tinyasr/blob/fe093cb214523821999dc66caca0a5ba0d87c07e/src/zapformer.rs)
implementations, adapted for packed weights, WGSL and WASM. The optional
word timing in the browser uses the upstream [emission timing convention](https://github.com/dkaraush/tinyasr/blob/fe093cb214523821999dc66caca0a5ba0d87c07e/src/text.rs)
with a 40 ms frame and a 320 ms lag adjustment. Word boundaries and offsets
are computed separately for each language using Intl.Segmenter.

The Russian path also follows the supplied `tinyasr-cuda-ru-0.3.1.zip`
(SHA-256 `07f6d704fa73daf5e24807a56fb923555547399322f238da5cd794d0d91385ef`).
The specialized accelerators, tests and prior benchmarks are in `native/`.
The original notices in the source file `native/NOTICE.md` include Apple's MIT notice for
the MLX lane mapping. The pinned checkpoint metadata was consolidated in
`native/tinyasr_cuda/checkpoint.json` on 2026-12-16.

Neither Git nor the builds include model weights. Transcription downloads
one immutable language package. Preserve notices, the license and access to
corresponding source when redistributing builds. The source for this project is
[pfrankov/tinyasr-gpu](https://github.com/pfrankov/tinyasr-gpu).

## Speaker models

Instant Voice to Text downloads the following files when preparing models
or processing a valid recording for the first time. The SDK loads them for
joint transcription, a standalone speaker run or explicit preparation.
The [manifest](https://github.com/pfrankov/tinyasr-gpu/blob/main/web/voice-models.js)
pins the revisions, sizes and SHA-256 digests. The Rust and WGSL code implements
the inference graphs directly. The web build contains neither ONNX Runtime nor
the two checkpoints.

- Voice activity and local speaker tracks use the MIT-licensed
  [ONNX Community export](https://huggingface.co/onnx-community/pyannote-segmentation-3.0/tree/733a93b6473d019a773298e08cefa686894b1854/onnx)
  of [pyannote segmentation 3.0](https://huggingface.co/pyannote/segmentation-3.0)
  by Hervé Bredin and contributors. The file is `onnx/model.onnx`, 5,986,908 bytes.
- Speaker embeddings use [TitaNet-S Optimized and Tuned](https://huggingface.co/notaneimu/titanet-s-optimized-onnx/tree/283246c06875a204ea6cc47d39576a4c090bbe75),
  `titanet-s-tuned.onnx`, 23,844,247 bytes. ONNX rewrites and fine-tuning
  copyright 2026 notaneimu. Derived from [NVIDIA NeMo TitaNet-S 1.19.0](https://catalog.ngc.nvidia.com/orgs/nvidia/nemo/models/titanet_small),
  copyright NVIDIA Corporation and contributors. See the export's
  [NOTICE](https://huggingface.co/notaneimu/titanet-s-optimized-onnx/blob/283246c06875a204ea6cc47d39576a4c090bbe75/NOTICE)
  and [Apache License 2.0](https://huggingface.co/notaneimu/titanet-s-optimized-onnx/blob/283246c06875a204ea6cc47d39576a4c090bbe75/LICENSE).

## One-hour recordings

Both samples are from *White Nights* (1848) by Fyodor Dostoevsky. LibriVox
[releases its recordings into the public domain in the US](https://librivox.org/pages/public-domain/)
and notes that their status can vary elsewhere.

- `web/example.opus` uses [the Russian original](https://librivox.org/557)
  read by Valery Yakovlev. We kept 00:00:28.920–01:00:28.920 from
  [the LibriVox M4B](https://archive.org/download/white_nights_librivox/BelyeNochi_librivox.m4b).
- `web/example-en.opus` uses [the English translation by Constance Garnett](https://librivox.org/white-nights-other-stories-by-fyodor-dostoyevsky/).
  We joined 00:00:39.000–00:28:55.800 of [First Night](https://archive.org/download/white_nights_1012_librivox/whitenights_01_dostoyevsky.mp3)
  read by Jennifer Anne Shivel and 00:00:28.800–00:32:12.000 of [Second Night](https://archive.org/download/white_nights_1012_librivox/whitenights_02_dostoyevsky.mp3)
  read by Bill Boerst. The cuts omit the introductions and credits.

Each clip contains 57,600,000 mono PCM16 samples at 16 kHz before Opus
encoding (voice, 6 kbit/s VBR, 60 ms packets). The English file uses three-second
Ogg pages. The website fetches only the selected clip on request. The standalone
HTML embeds both clips. The player derives its waveform from 100 ms blocks of
decoded audio. The SDK contains neither recording.

To reproduce the clips and verify SHA-256 of the sources and outputs, use
FFmpeg 9.0.2, libopus 1.6.1 and Python 3.12.

```sh
python3 scripts/verify_demo.py BelyeNochi_librivox.m4b
python3 scripts/verify_demo.py --language en whitenights_01_dostoyevsky.mp3 whitenights_02_dostoyevsky.mp3
```

## Test fixture

`tests/fixtures/ru.wav` is from [Google FLEURS, Russian development set](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/ru_ru),
[Conneau et al., 2022](https://arxiv.org/abs/2205.12446), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Source file `dev/8613300018964988460.wav`, sentence 1607. Original SHA-256
`35191bb584e6bcb3ae4f26f7bd5449d8d570c044608c930a998206ad21c0e7f5`.
Converted from float WAV to 16-bit PCM, preserving all 86,400 mono samples
at 16 kHz. This test fixture is excluded from the web distribution.

## Interface font

Onest variable font, Latin and Cyrillic subsets. Copyright 2021 The Onest
Project Authors (https://github.com/simpals/onest). Distributed under the
SIL Open Font License 1.1, from
[Fontsource Onest 5.3.2](https://www.npmjs.com/package/@fontsource-variable/onest/v/5.3.2).
The website includes `fonts/OFL.txt` alongside the fonts. The standalone
HTML includes the same notice. The SDK and native executables contain no fonts.
