# Native speech recognition on one RTX 4090

[Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/) · [Individual runs and hashes](demo-native.csv) · [Reproduce](#reproduce-the-benchmark)

We ran each native CUDA engine on both one-hour recordings on December 21, 2026 (UTC). **Time** is the median of three runs after one full warm-up. **Speed** is how many seconds of audio the engine processed per second. **Relative time** divides that model's elapsed time by TinyASR's on the same recording. A lower word error rate (WER) means fewer errors.

Click **WER** in either demo to show or hide the native results above the transcript. The player measures the active model time on your own device. The browser's WER follows the displayed text as you run **Improve** or correct a word. The native benchmark stays unchanged. The page downloads no weights or transcripts for the competing models.

## Russian · Обыкновенная история

7,603 reference words

| Model | Edits | WER | Time | Range | Speed | Relative time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TinyASR | 318 | 4.18% | 2.220 s | 2.220–2.228 s | 1,622× | 1.00× |
| Parakeet TDT v3 | 361 | 4.75% | 5.064 s | 5.064–5.735 s | 711× | 2.28× |
| GigaAM v4 RNN-T | 152 | **2.00%** | 5.446 s | 5.445–5.485 s | 661× | 2.45× |
| Whisper large-v3-turbo | 276 | 3.63% | 88.002 s | 87.976–88.097 s | 41× | 39.64× |

## English · White Nights

9,315 reference words

| Model | Edits | WER | Time | Range | Speed | Relative time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TinyASR | 381 | 4.09% | 2.063 s | 2.057–2.071 s | 1,745× | 1.00× |
| Parakeet TDT v3 | 224 | 2.40% | 4.669 s | 4.662–4.671 s | 771× | 2.26× |
| GigaAM v4 RNN-T | 313 | 3.36% | 7.346 s | 7.182–7.462 s | 490× | 3.56× |
| Whisper large-v3-turbo | 215 | **2.31%** | 69.533 s | 69.476–69.822 s | 52× | 33.70× |

All four engines produced exactly the same text on each repeat of a given recording, including warm-up. [TinyASR in the browser](verification.md#one-hour-demo-wer) and the native **Improve** path produced the same normalized words on both hours. Raw Russian text matched byte for byte. English capitalization and punctuation differed at the change of reader. The browser had speaker turns available. The native benchmark took audio only.

## What changed in TinyASR

The [earlier native comparison](https://github.com/pfrankov/tinyasr-gpu/blob/5b5f145c9940b794885be484875412a5c1ed3216/docs/demo-native.md) measured the CUDA engine distributed with WhisperServer. It shared the same 16-second encoder windows between greedy and beam 4 decoding. This run measures the native Rust implementation in this repository with **Improve**. All three competing models keep their original measurements on the same machine and waveforms.

| Recording | Previous errors | New errors | Previous median | New median | Draft / review / extra windows |
| --- | ---: | ---: | ---: | ---: | ---: |
| Russian | 334 · 4.39% | 318 · 4.18% | 1.315 s | 2.220 s | 240 / 208 / 41 |
| English | 410 · 4.40% | 381 · 4.09% | 1.190 s | 2.063 s | 242 / 207 / 49 |

The extra acoustic pass accounts for most of the additional work. We replayed both hours during development. A 20-second draft followed by beam 5 on 24-second windows gave 334 and 384 edits. Aligning the two timelines and protecting missing speech gave 329 and 384. Listening again across disputed cuts reduced that to 318 and 382. Keeping an independently corroborated name in the same context removed the final English discrepancy. The name comes from speech in the recording. These steps interact, so their gains need not add up on different material.

Batching up to 256 windows per CUDA readback and reusing interior log-mel frames reduced the two-pass medians from 2.640 to 2.220 seconds in Russian and 2.417 to 2.063 in English. All text hashes were unchanged. Reflected edges and windows with a gain adjustment get fresh features. The feature cache is bounded at 128 MiB. The CUDA queue also accounts for available device memory.

### Other recordings

On 192 additional inputs, 23.19 hours in total, the native CUDA error count went from 25,175 to 24,619 over 204,022 reference words. WER is the sum of errors divided by the sum of words. **104 recordings improved, 25 stayed level and 63 got worse.** The largest individual regression was 34 edits on a meeting. The [per-recording CSV](native-quality.csv) includes audio hashes, both output hashes and all regressions.

| Recordings | Count | Reference words | Previous WER | Improve WER |
| --- | ---: | ---: | ---: | ---: |
| Earlier Russian sample | 1 | 8,541 | 18.29% | 16.47% |
| FLEURS Russian dev | 1 | 6,501 | 6.37% | 5.71% |
| FLEURS Russian test | 1 | 15,105 | 5.94% | 5.65% |
| FLEURS English dev | 1 | 8,323 | 10.12% | 9.89% |
| FLEURS English test | 1 | 14,573 | 9.30% | 8.56% |
| AMI meetings | 10 | 44,838 | 29.88% | 29.75% |
| LibriSpeech test-clean | 87 | 53,120 | 4.44% | 4.36% |
| LibriSpeech test-other | 90 | 53,021 | 8.20% | 8.04% |
| **All additional recordings** | **192** | **204,022** | **12.34%** | **12.07%** |

These inputs come from the [file-window study](file-windows.md). Each [FLEURS split](optimization/inputs.csv) is one continuous recording in filename order without inserted gaps. AMI uses the ten [headset mixes](ranking/meetings.csv) with the original overlapping speech. The [LibriSpeech assembler](../scripts/prepare-librispeech.py) groups full test splits into chapters. Both native engines used the same input and no speaker or spelling hints. We ran the earlier 16-second CUDA engine with its standard batch size, then the new CLI with `--backend cuda --improve --jsonl`. Each input starts with empty language history. This checks transfer beyond the demo hours. Some of this material was also used in earlier browser experiments.

### Device and language checks

The native Russian and English hour transcripts also matched byte for byte across Windows CUDA, DirectX 12 and Vulkan on the RTX 4090, Linux CUDA through WSL2 on the same GPU, and Metal on a MacBook Pro M4 Pro. The comparison table uses only direct Windows CUDA times. The [native language check](native-samples.csv) covers 94 language codes from all 37 packages on the same [74 short recordings](file-windows/language-samples.csv) as the browser checks. For every code, the CPU and CUDA review hashes matched the archived browser Improve hash. Shared recordings and short clips make this an implementation check. Only the longer test sets above have error rates in this report.

## Full Whisper large-v3 control

The same native CLI also processed the full 32-layer decoder. On both hours its output got stuck on a phrase. The decoder kept advancing its timestamps. A timer alone would wrongly count this as successful transcription. The app shows the four-layer **large-v3-turbo** result, and the raw data retain the full model as a separate control. No prompt, chunking workaround or repetition filter was applied.

| Recording | Median elapsed | Edits | WER | Longest run of identical segments | Interval |
| --- | ---: | ---: | ---: | ---: | --- |
| Russian | 196.209 s | 5,911 | 77.75% | 94 | 15:14.740–60:00.000 |
| English | 519.342 s | 26,025 | 279.39% | 2,923 | 11:02.320–59:58.320 |

The number of insertions has no upper bound, so WER can exceed 100%. The CSV records the longest run of consecutive identical whisper.cpp segments and its offsets. Blank fields mean the engine returned a single transcript. Raw speed ratios for failed runs do not measure useful throughput.

As a control we started a fresh CLI process inside the affected part of each recording with `-ot 1200000 -d 60000` (start at 20:00, request 60 seconds). The same weights produced a contiguous exact match of 133 normalized reference words in Russian and 76 in English. Neither output repeated a segment. The speech was present and recognizable at that position. This isolates a failure during continuous decoding on these inputs. It does not identify the internal trigger or predict accuracy on other recordings. The short controls did not enter the benchmark.

## What the times measure

All recognizers used the same GeForce RTX 4090 (24 GB), Intel Core i7-11700KF and 32 GB RAM. The system ran Windows 11 Pro build 22631 with NVIDIA driver 581.29. Only one recognizer ran at a time. We measured ready-to-use native applications, including their host work. Different model sizes, decoders, libraries and batch strategies all contribute to the gap.

We decoded each [demo file](../NOTICE.md#one-hour-recordings) once with TinyASR's audio reader and wrote the exact 57,600,000 mono samples as 16 kHz float32 WAV. Each model processed the whole hour in order. No external prompt, personal dictionary, saved history, preselected cuts or reference words were supplied. For each model and language, run 0 warmed the engine on the whole recording. Runs 1–3 started with fresh transcript state. We took the median elapsed time and divided 3,600 seconds by it **before rounding**. A higher multiplier means faster transcription.

Timing starts with decoded audio in memory and stops as the engine returns its text. It includes feature extraction, each implementation's segmentation, inference and decoding. It excludes model and file loading, setup, saving files and scoring. We used the actual implementation's output for both its timing and WER.

- [TinyASR CUDA](../src/quality/mod.rs) used the same `en-ru-uk.tzf` checkpoint as the browser, with the full native review enabled. It learns from the recording, ranks alternatives in time order, revisits quiet cuts in larger windows, preserves missed speech and checks selected boundaries with a fresh greedy pass. The [clock](../examples/native-bench.rs) measures the complete `FileRecognizer::transcribe` call, including both passes and spelling corrections. It receives no book, speaker metadata or user history.
- [GigaAM v4 RNN-T](https://huggingface.co/ai-sage/GigaAM-v4/tree/9fe3ebf50c9e0cce5eed60d546938632238b6a96) used the official `transcribe_longform` method, full context, FP16 encoder and the formatted E2E output. The default method computes both heads. Timing starts when its original audio loader returns, before the built-in speech detector. The script checks every decoded sample against the common WAV.
- [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/tree/541d1f99c6b0c3cd0b11a95167540bb8edefd82b) ran NeMo 3.1.0 with the [documented long-form attention setting](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3#transcribing-long-form-audio) of 256 frames on either side and the default batched greedy decoder. The runner checks that switching attention preserves all learned parameters, then passes the entire waveform to `transcribe`. Both PyTorch timers synchronize CUDA before reading the final time.
- [whisper.cpp v1.9.6](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6) used the [unquantized GGML weights](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1), known recording language and CLI defaults, including beam 5. Four copies of the same input path in a single CLI call reuse the model. The [timer patch](../scripts/demo-native/whisper.patch) adds a monotonic clock around `whisper_full_parallel`. No inference code changes.

The [scorer](../scripts/benchmark-demo-models.mjs) validates the recording, waveform, book and transcript hashes and checks the GPU name. It applies [the page's word normalization and edit distance](../web/wer.js). WER counts inserted, deleted and substituted words as a percentage of the reference word count. Case, punctuation and the Russian е/ё distinction are ignored. Numerals and spelled-out numbers can differ. These two hours of narration do not predict accuracy on meetings or noisy microphones.

## Reproduce the benchmark

Use fresh working directories. The commands below start in this repository in a Visual Studio x64 developer PowerShell. They require Git, Node 24, stable Rust with the WASM target, Python 3.12, uv, FFmpeg, CMake, Ninja and a CUDA toolkit with NVRTC and cuBLAS on the DLL path. The measured Windows binaries used CUDA 12.1 for whisper.cpp and the TinyASR libraries, and PyTorch 2.9.1 with CUDA 12.8 for the Python models. The Rust executable was cross-built for `x86_64-pc-windows-gnu` with Rust 1.100.1 and Zig 0.17.1. A Windows build can use the native Rust toolchain.

### Prepare inputs and weights

The benchmark scripts never download models in a timed call. The separate working directory under `target` keeps checkpoints and full transcripts out of the site.

```powershell
$work = Join-Path $PWD 'target/demo-native'
New-Item -ItemType Directory "$work/runs" -Force | Out-Null
rustup target add wasm32-unknown-unknown
npm ci
npm run build
node --experimental-wasm-jspi scripts/benchmark-demo-models.mjs audio "$work/wav"
cargo run --locked --release --features cli --bin tinyasr -- --lang ru --fetch

uv venv --python 3.12 "$work/env"
$py = "$work/env/Scripts/python.exe"
uv pip install --python $py torch==2.9.1 torchaudio==2.9.1 --index-url https://download.pytorch.org/whl/cu128
uv pip install --python $py "nemo_toolkit[asr]==3.1.0" lhotse==2.0.0a6 numpy==2.3.4 transformers==4.57.6 huggingface-hub==0.36.2 omegaconf==2.3.1 sentencepiece==0.2.3 soundfile==0.13.1
uv pip check --python $py
$hf = "$work/env/Scripts/hf.exe"
& $hf download ai-sage/GigaAM-v4 --revision 9fe3ebf50c9e0cce5eed60d546938632238b6a96 --include "*.json" "*.model" "*.safetensors" "modeling_gigaam.py" --local-dir "$work/gigaam"
& $hf download nvidia/parakeet-tdt-0.6b-v3 parakeet-tdt-0.6b-v3.nemo --revision 541d1f99c6b0c3cd0b11a95167540bb8edefd82b --local-dir "$work/parakeet"
& $hf download ggerganov/whisper.cpp ggml-large-v3-turbo.bin ggml-large-v3.bin --revision 5359861c739e955e79d9a303bcbc70fb988958b1 --local-dir "$work/models"
```

### Build the native clocks

Build TinyASR directly in this checkout. The only external source patch adds the whisper.cpp clock to the pinned release.

```powershell
cargo build --locked --release --features cli,cuda --bin tinyasr --example native-bench
$compare = "$PWD/target/release/examples/native-bench.exe"

$cpp = "$work/whisper.cpp"
git clone -c core.autocrlf=false --depth=1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp.git $cpp
git -C $cpp apply "$PWD/scripts/demo-native/whisper.patch"
cmake -G Ninja -S $cpp -B "$cpp/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=89 -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON
cmake --build "$cpp/build" --target whisper-cli --parallel 4
$whisper = "$cpp/build/bin/whisper-cli.exe"
```

### Run each model and score the transcripts

Use the same idle GPU for every command. The [runner](../scripts/demo-native/run.py) checks the pinned files before inference. For GigaAM this includes its Python model code. Each call creates a new output directory. It records every run's UTF-8 text and a separate timing record. The last command reads the books only after all recognition has finished.

```powershell
$env:OMP_NUM_THREADS = '4'
$env:MKL_NUM_THREADS = '4'
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
$run = 'scripts/demo-native/run.py'
& $py $run tinyasr .cache/en-ru-uk.tzf "$work/wav" "$work/runs/tinyasr" --exe $compare
& $py $run whisper-turbo "$work/models/ggml-large-v3-turbo.bin" "$work/wav" "$work/runs/whisper-turbo" --exe $whisper
& $py $run whisper-large "$work/models/ggml-large-v3.bin" "$work/wav" "$work/runs/whisper-large" --exe $whisper
& $py $run gigaam "$work/gigaam" "$work/wav" "$work/runs/gigaam"
& $py $run parakeet "$work/parakeet" "$work/wav" "$work/runs/parakeet"
node scripts/benchmark-demo-models.mjs score "$work/wav" "$work/runs" | Set-Content -Encoding ascii "$work/scores.csv"
```

The CSV includes run 0 for auditing. Keep it separate. Group the other three rows by language and model. Check the text hashes and inspect any repetitions before publishing a rate. The [regression test](../tests/wer.test.mjs) checks the site's fixed values against the raw CSV, including the correct reference per language. Use [the browser protocol](benchmarks.md#measure-demo-wer) to reproduce live WER separately.
