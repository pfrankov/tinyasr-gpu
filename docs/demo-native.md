# Native speech recognition on one RTX 4090

[Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/) · [Individual runs and hashes](demo-native.csv) · [Reproduce](#reproduce-the-benchmark)

We measured all models natively on the same RTX 4090. TinyASR ran through the WhisperServer Rust engine with CUDA explicitly enabled. **Time** is the median of three runs after one full warm-up. **Speed** is how many seconds of audio the engine processed per second. **Relative time** divides that model's elapsed time by TinyASR's on the same recording. A lower word error rate (WER) means fewer errors.

Click **WER** in either demo to show or hide the native results above the transcript. The player's large speed figure measures active browser model time on your own device. The browser's WER follows the displayed text as you run **Improve** or correct a word. The native benchmark stays unchanged. The page downloads no weights or transcripts for the competing models.

## Russian · Обыкновенная история

7,603 reference words

| Model | Edits | WER | Time | Range | Speed | Relative time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TinyASR · WhisperServer | 318 | 4.18% | 2.176 s | 2.168–2.192 s | 1,655× | 1.00× |
| Parakeet TDT v3 | 361 | 4.75% | 5.064 s | 5.064–5.735 s | 711× | 2.33× |
| GigaAM v4 RNN-T | 152 | **2.00%** | 5.446 s | 5.445–5.485 s | 661× | 2.50× |
| Whisper large-v3-turbo | 276 | 3.63% | 88.002 s | 87.976–88.097 s | 41× | 40.45× |

## English · White Nights

9,315 reference words

| Model | Edits | WER | Time | Range | Speed | Relative time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TinyASR · WhisperServer | 381 | 4.09% | 1.969 s | 1.956–1.987 s | 1,828× | 1.00× |
| Parakeet TDT v3 | 224 | 2.40% | 4.669 s | 4.662–4.671 s | 771× | 2.37× |
| GigaAM v4 RNN-T | 313 | 3.36% | 7.346 s | 7.182–7.462 s | 490× | 3.73× |
| Whisper large-v3-turbo | 215 | **2.31%** | 69.533 s | 69.476–69.822 s | 52× | 35.31× |

For each engine and recording, the transcript stayed identical across all four runs. The [individual measurements](demo-native.csv) include the engine, GPU, backend, clocks and hashes. We reused the saved GigaAM, Parakeet and whisper.cpp measurements after checking the device, input hashes, warm-up and timing boundaries. Rescoring the saved transcripts reproduced every published edit count.

## Other recordings

A separate test of the native TinyASR GPU CLI (`--backend cuda --improve --jsonl`) covers [192 additional recordings](native-quality.csv) totaling 23.19 hours. Each input began with empty language history and no speaker or spelling hints. We summed the edits and reference words across recordings before computing WER.

| Recordings | Count | Reference words | Edits | WER |
| --- | ---: | ---: | ---: | ---: |
| Russian · White Nights | 1 | 8,541 | 1,407 | 16.47% |
| FLEURS Russian dev | 1 | 6,501 | 371 | 5.71% |
| FLEURS Russian test | 1 | 15,105 | 854 | 5.65% |
| FLEURS English dev | 1 | 8,323 | 823 | 9.89% |
| FLEURS English test | 1 | 14,573 | 1,247 | 8.56% |
| AMI meetings | 10 | 44,838 | 13,339 | 29.75% |
| LibriSpeech test-clean | 87 | 53,120 | 2,318 | 4.36% |
| LibriSpeech test-other | 90 | 53,021 | 4,260 | 8.03% |
| All recordings | 192 | 204,022 | 24,619 | 12.07% |

Each [FLEURS split](optimization/inputs.csv) is a single continuous recording in filename order without inserted gaps. The [Metal study](verification.md#russian-asr-comparison) scores each clip independently. AMI uses ten [headset mixes](ranking/meetings.csv) with overlapping speech. The [LibriSpeech assembler](../scripts/prepare-librispeech.py) groups the complete test splits into chapters.

### Device and language checks

In a separate TinyASR GPU CLI check, the native Russian and English hour transcripts matched byte for byte across Windows CUDA, DirectX 12 and Vulkan on the RTX 4090, Linux CUDA through WSL2 on the same GPU, and Metal on a MacBook Pro M4 Pro. The comparison table uses only direct Windows CUDA times. The [native language check](native-samples.csv) covers 94 language codes from all 37 packages on the same [74 short recordings](file-windows/language-samples.csv) as the browser checks. For every code, the CPU and CUDA review hashes matched the browser Improve hash. Shared recordings and short clips make this an implementation check. Only the longer test sets above have error rates in this report.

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

- [TinyASR in WhisperServer](https://github.com/pfrankov/whisper-server/tree/70b20f6258dcf8d0e791f8d534a12c2e799fcb87/ThirdParty/TinyASRGPU) used `en-ru-uk.tzf`. The [measurement adapter](../scripts/demo-native/whisperserver.rs) calls the native Rust file engine directly. The clock includes `begin`, all work in `next_with` and joining the returned text. The first pass builds a dictionary from the recording. Quality review includes beam 5, context ranking and selective checks at quiet cuts. CUDA is required. There is no HTTP transfer, browser, or PCM16 conversion in this measurement.

- [GigaAM v4 RNN-T](https://huggingface.co/ai-sage/GigaAM-v4/tree/9fe3ebf50c9e0cce5eed60d546938632238b6a96) used the official `transcribe_longform` method, full context, FP16 encoder and the formatted E2E output. The default method computes both heads. Timing starts when its original audio loader returns, before the built-in speech detector. The script checks every decoded sample against the common WAV.
- [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/tree/541d1f99c6b0c3cd0b11a95167540bb8edefd82b) ran NeMo 3.1.0 with the [documented long-form attention setting](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3#transcribing-long-form-audio) of 256 frames on either side and the default batched greedy decoder. The runner checks that switching attention preserves all learned parameters, then passes the entire waveform to `transcribe`. Both PyTorch timers synchronize CUDA before reading the final time.
- [whisper.cpp v1.9.6](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6) used the [unquantized GGML weights](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1), known recording language and CLI defaults, including beam 5. Four copies of the same input path in a single CLI call reuse the model. The [timer patch](../scripts/demo-native/whisper.patch) adds a monotonic clock around `whisper_full_parallel`. No inference code changes.

The [scorer](../scripts/benchmark-demo-models.mjs) checks the recording, waveform, book and transcript hashes. It requires a single GPU, CUDA for every row and the designated native engine for each model. It applies [the page's word normalization and edit distance](../web/wer.js). WER counts inserted, deleted and substituted words as a percentage of the reference word count. Case, punctuation and the Russian е/ё distinction are ignored. Numerals and spelled-out numbers can differ. These two hours of narration do not predict accuracy on meetings or noisy microphones.

## Reproduce the benchmark

Use fresh working directories. The commands below start in this repository in a Visual Studio x64 developer PowerShell. They require Git, Node 24, stable Rust with the WASM target, Python 3.12, uv, FFmpeg, CMake, Ninja and a CUDA toolkit with NVRTC and cuBLAS on the DLL path. The measured Windows binaries used CUDA 12.1 for whisper.cpp and the TinyASR libraries, and PyTorch 2.9.1 with CUDA 12.8 for the Python models. We cross-compiled the Rust executable for `x86_64-pc-windows-gnu` using the locked WhisperServer Rust workspace. A Windows build can use the native Rust toolchain.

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

Build the measurement adapter inside the pinned WhisperServer workspace. It uses the same inference code and word filters as the application. The whisper.cpp patch adds timing only.

```powershell
$ws = "$work/whisper-server"
git clone --no-checkout https://github.com/pfrankov/whisper-server.git $ws
git -C $ws checkout --detach 70b20f6258dcf8d0e791f8d534a12c2e799fcb87
& $py "$ws/scripts/prepare_rust.py"
$crate = "$ws/ThirdParty/TinyASRGPU"
Copy-Item scripts/demo-native/whisperserver.rs "$crate/examples/whisperserver.rs"
cargo build --locked --release --example whisperserver --manifest-path "$crate/Cargo.toml" --target-dir "$work/engine"
$compare = "$work/engine/release/examples/whisperserver.exe"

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
