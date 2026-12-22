# Native transcription on one RTX 4090

[Results](../README.md#benchmarks) · [Individual runs and hashes](demo-native.csv) · [Reproduce](#reproduce-the-benchmark)

The **WER** button above either [demo transcript](https://pfrankov.github.io/tinyasr-gpu/) opens the RTX 4090 results. Browser edits and **Improve** change the displayed transcript’s WER. The native results stay fixed.

## What the times measure

We timed complete transcriptions from decoded audio to text on one Windows PC with an RTX 4090, i7-11700KF and 32 GB of RAM. The two [recordings](../NOTICE.md#one-hour-recordings) have 57,600,000 mono samples each at 16 kHz. Every engine read the same float32 WAV for each language, with no prompts or saved history.

Run 0 warms each model. The table uses the median of runs 1–3. Speed equals 3,600 seconds divided by that time. The [scorer](../scripts/benchmark-demo-models.mjs) checks the input and transcript hashes and computes WER against the books only after recognition. We verified and reused the saved Parakeet, GigaAM and whisper.cpp runs.

- [TinyASR in WhisperServer](https://github.com/pfrankov/whisper-server/tree/9cb64f110c65b6d3df22495df810393b85832c8f/ThirdParty/TinyASRGPU) uses `en-ru-uk.tzf` in both modes. **Quality** runs the draft, five-path review and boundary checks with a fresh recording dictionary. **Fast** uses 20 ms frame spacing, a half-precision CUDA encoder and one greedy pass. The [adapter](../scripts/demo-native/whisperserver.rs) times both paths from the start of each request through joining the final text. `model_ms` separately records encoder and decoder intervals on CUDA.
- [GigaAM v4 RNN-T](https://huggingface.co/ai-sage/GigaAM-v4/tree/9fe3ebf50c9e0cce5eed60d546938632238b6a96) uses the original `transcribe_longform` with FP16 encoder and formatted E2E text. Timing includes its speech detector.
- [Parakeet TDT v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/tree/541d1f99c6b0c3cd0b11a95167540bb8edefd82b) uses NeMo 3.1.0 and the [long-form attention setting](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3#transcribing-long-form-audio) of 256 frames per side.
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6) runs the [unquantized large-v3-turbo weights](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1) with the known language and default CLI decoding.

## Other recordings

The TinyASR GPU [native CLI](../README.md#quick-start) was also tested on [192 recordings](native-quality.csv) and [short samples in every supported language](native-samples.csv). The [Russian FLEURS study](verification.md#russian-asr-comparison) evaluates 775 clips independently on Metal.

## Full Whisper large-v3 control

The 32-layer decoder repeated a phrase for over 40 minutes on both hours. The [raw CSV](demo-native.csv) keeps the failed runs and their exact repetition intervals. The comparison uses the working large-v3-turbo run.

## Reproduce the benchmark

### Time TinyASR alone

The [WhisperServer CLI](https://github.com/pfrankov/whisper-server/blob/9cb64f110c65b6d3df22495df810393b85832c8f/docs/tinyasr.md#measure-your-recording) can time an arbitrary file. To reproduce the demo’s matched PCM inputs without downloading other models, use the following from this checkout in Bash on Apple Silicon or NVIDIA Linux. The adapter requires Metal on macOS and CUDA elsewhere.

```sh
set -e
work=target/tinyasr-hours
mkdir -p "$work"
rustup target add wasm32-unknown-unknown
npm ci
npm run build
node --experimental-wasm-jspi scripts/benchmark-demo-models.mjs audio "$work/wav"
cargo run --release --locked --features cli --bin tinyasr -- --lang ru --fetch
git clone --no-checkout https://github.com/pfrankov/whisper-server.git "$work/engine"
git -C "$work/engine" checkout --detach 9cb64f110c65b6d3df22495df810393b85832c8f
python3 "$work/engine/scripts/prepare_rust.py"
crate="$work/engine/ThirdParty/TinyASRGPU"
cp scripts/demo-native/whisperserver.rs "$crate/examples/"
cargo build --locked --release --example whisperserver --manifest-path "$crate/Cargo.toml" --target-dir "$work/bin"
for lang in en ru
do
  for model in tinyasr-fast tinyasr
  do
    "$work/bin/release/examples/whisperserver" .cache/en-ru-uk.tzf "$lang" "$model" 3 \
      "$work/wav/$lang.wav" > "$work/$model-$lang.jsonl"
  done
done
PYTHONPATH=native python3 - <<'PY'
import json, statistics
from pathlib import Path
from tinyasr_cuda.score import distance, norm
for p in sorted(Path("target/tinyasr-hours").glob("tinyasr*.jsonl")):
    meta, warmup, *runs = map(json.loads, p.read_text(encoding="utf-8").splitlines())
    assert len(runs) == 3 and all(r["text"] == warmup["text"] for r in runs)
    suffix = {"en": "-en", "ru": ""}[meta["language"]]
    ref = json.loads(Path(f"web/example{suffix}.wer.json").read_bytes())
    words = [ref["vocabulary"][i] for i in ref["words"]]
    ms = statistics.median(r["ms"] for r in runs)
    wer = distance(words, norm(warmup["text"])) / len(words)
    print(meta["device"], p.stem, f"{ms:.1f} ms", f"{3_600_000 / ms:,.0f}×", f"{wer:.2%} WER")
PY
```

The [matched M4 Pro and RTX 4090 runs](https://github.com/pfrankov/whisper-server/blob/9cb64f110c65b6d3df22495df810393b85832c8f/docs/tinyasr-runs.csv) use this adapter. The site’s five-model table uses only Windows CUDA.

### Compare every model on Windows

Use fresh working directories. The commands below start in this repository in a Visual Studio x64 developer PowerShell. They require Git, Node 24, stable Rust with the WASM target, Python 3.12, uv, FFmpeg, CMake, Ninja and a CUDA toolkit with NVRTC and cuBLAS on the DLL path. The measured Windows binaries used CUDA 12.1 for whisper.cpp and the TinyASR libraries, and PyTorch 2.9.1 with CUDA 12.8 for the Python models. We cross-compiled the Rust executable for `x86_64-pc-windows-gnu` using the locked WhisperServer Rust workspace. A Windows build can use the native Rust toolchain.

#### Prepare inputs and weights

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

#### Build the native adapters

Build the measurement adapter inside the pinned WhisperServer workspace. It uses the same inference code and word filters as the application. The whisper.cpp patch adds timing only.

```powershell
$ws = "$work/whisper-server"
git clone --no-checkout https://github.com/pfrankov/whisper-server.git $ws
git -C $ws checkout --detach 9cb64f110c65b6d3df22495df810393b85832c8f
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

#### Run each model and score the transcripts

Use the same idle GPU for every command. The [runner](../scripts/demo-native/run.py) checks the pinned files before inference. For GigaAM this includes its Python model code. Each call creates a new output directory. It records every run's UTF-8 text and a separate timing record. The last command reads the books only after all recognition has finished.

```powershell
$env:OMP_NUM_THREADS = '4'
$env:MKL_NUM_THREADS = '4'
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
$run = 'scripts/demo-native/run.py'
& $py $run tinyasr-fast .cache/en-ru-uk.tzf "$work/wav" "$work/runs/tinyasr-fast" --exe $compare
& $py $run tinyasr .cache/en-ru-uk.tzf "$work/wav" "$work/runs/tinyasr" --exe $compare
& $py $run whisper-turbo "$work/models/ggml-large-v3-turbo.bin" "$work/wav" "$work/runs/whisper-turbo" --exe $whisper
& $py $run whisper-large "$work/models/ggml-large-v3.bin" "$work/wav" "$work/runs/whisper-large" --exe $whisper
& $py $run gigaam "$work/gigaam" "$work/wav" "$work/runs/gigaam"
& $py $run parakeet "$work/parakeet" "$work/wav" "$work/runs/parakeet"
node scripts/benchmark-demo-models.mjs score "$work/wav" "$work/runs" | Set-Content -Encoding ascii "$work/scores.csv"
```

Use the `ms` column for the native ranking. [Regression tests](../tests/wer.test.mjs) check the median times, WER, input hashes and the full Whisper control.
