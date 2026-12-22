# Native transcription on one RTX 4090

[Results](../README.md#benchmarks) · [Individual runs and hashes](demo-native.csv) · [Reproduce](#reproduce-the-benchmark)

The **WER** button above either [demo transcript](https://pfrankov.github.io/tinyasr-gpu/) opens the RTX 4090 results. Browser edits and **Improve** change the displayed transcript’s WER. The native results stay fixed.

## What the times measure

All models ran on the same RTX 4090 PC (i7-11700KF, 32 GB RAM). Timing starts with decoded audio and stops when the engine returns the transcript. Loading models, writing files and scoring are excluded. No prompts or saved history were used. The WhisperServer Linux CLI used CUDA under WSL2. The other engines used CUDA on Windows.

The [two hours](../NOTICE.md#one-hour-recordings) contain 57,600,000 mono samples each at 16 kHz. The [input and scoring script](../scripts/benchmark-demo-models.mjs) checks that the CLI’s PCM16 WAV and the float WAV used by the other engines decode to **identical samples**. Compare `pcm_sha256` across models. The WAV file hashes differ because the containers use different sample formats.

Each engine warms up once. The table uses the median of runs 1–3. Speed equals 3,600 seconds divided by that unrounded time. The CLI reports only timed runs. Other engines also log their warm-up as run 0. We reused their saved results after verifying the input and transcript hashes. Only the scorer reads the books.

- [WhisperServer](https://github.com/pfrankov/whisper-server/tree/de7214fd55cbbbc5f6e9333464a94402a05d8558) uses `en-ru-uk.tzf` in both modes. **Quality** runs the draft, five-path review and boundary checks with a fresh recording dictionary. **Fast** uses 20 ms frame spacing, a half-precision CUDA encoder and one greedy pass. The comparison uses the complete CLI `recognition_s` time. The separate `model_ms` column covers the CUDA encoder and decoder.
- [GigaAM v4 RNN-T](https://huggingface.co/ai-sage/GigaAM-v4/tree/9fe3ebf50c9e0cce5eed60d546938632238b6a96) uses the original `transcribe_longform` with FP16 encoder and formatted E2E text. Timing includes its speech detector.
- [Parakeet TDT v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/tree/541d1f99c6b0c3cd0b11a95167540bb8edefd82b) uses NeMo 3.1.0 and the [long-form attention setting](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3#transcribing-long-form-audio) of 256 frames per side.
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6) runs the [unquantized large-v3-turbo weights](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1) with the known language and default CLI decoding. The timer covers `whisper_full_parallel`, before TXT export.

## Other recordings

The TinyASR GPU [native CLI](../README.md#quick-start) was also tested on [192 recordings](native-quality.csv) and [short samples in every supported language](native-samples.csv). The [Russian FLEURS study](verification.md#russian-asr-comparison) evaluates 775 clips independently on Metal.

## Full Whisper large-v3 control

The 32-layer decoder repeated a phrase for over 40 minutes on both hours. The [raw CSV](demo-native.csv) keeps the failed runs and their exact repetition intervals. The comparison uses the working large-v3-turbo run.

## Reproduce the benchmark

### Time TinyASR alone

Extract the [WhisperServer 3.3.0 CLI](https://github.com/pfrankov/whisper-server/releases/tag/3.3.0) for macOS or Linux. Set `WS` to its directory. Use `device=metal` on Apple Silicon or `device=cuda` on Linux with NVIDIA. From this checkout, prepare the recordings and run both profiles in Bash.

```sh
set -e
work=target/tinyasr-hours
device=cuda
rustup target add wasm32-unknown-unknown
npm ci
npm run build
node --experimental-wasm-jspi scripts/benchmark-demo-models.mjs audio "$work/wav"
for lang in en ru
do
  for model in tinyasr-fast tinyasr
  do
    "$WS"/whisper-server transcribe "$work/wav/$lang-16.wav" --offline \
      --language "$lang" --model "$model" --tinyasr-backend "$device" \
      --format text --benchmark 3 > "$work/$model-$lang.txt" 2> "$work/$model-$lang.json"
  done
done
PYTHONPATH=native python3 - <<'PY'
import json, statistics
from pathlib import Path
from tinyasr_cuda.score import distance, norm
for path in sorted(Path("target/tinyasr-hours").glob("tinyasr*.txt")):
    log = path.with_suffix(".json").read_text()
    info, = [json.loads(line) for line in log.splitlines() if line.startswith("{") and '"recognition_s"' in line]
    lang = path.stem.split("-")[-1]
    suffix = "-en" if lang == "en" else ""
    ref = json.loads(Path(f"web/example{suffix}.wer.json").read_bytes())
    words = [ref["vocabulary"][i] for i in ref["words"]]
    seconds = statistics.median(info["recognition_s"])
    wer = distance(words, norm(path.read_text(encoding="utf-8"))) / len(words)
    print(info["backend"], path.stem, f"{seconds:.6f} s", f"{3600 / seconds:,.0f}×", f"{wer:.2%} WER")
PY
```

See the [individual Mac and RTX 4090 CLI measurements](https://github.com/pfrankov/whisper-server/blob/de7214fd55cbbbc5f6e9333464a94402a05d8558/docs/tinyasr-runs.csv). Only the CUDA results appear in the site's five-model comparison.

### Compare every model on Windows

Use fresh working directories. The commands below start in this repository in a Visual Studio x64 developer PowerShell. They require Git, Node 24, stable Rust with the WASM target, Python 3.12, uv, FFmpeg, CMake, Ninja and a CUDA toolkit with NVRTC and cuBLAS on the DLL path. The Windows measurements use CUDA 12.1 for whisper.cpp and PyTorch 2.9.1 with CUDA 12.8 for the Python models. The Linux CLI used CUDA 12.8 under WSL2.

#### Prepare inputs and weights

The benchmark scripts never download models in a timed call. The separate working directory under `target` keeps checkpoints and full transcripts out of the site.

```powershell
$work = Join-Path $PWD 'target/demo-native'
New-Item -ItemType Directory "$work/runs" -Force | Out-Null
rustup target add wasm32-unknown-unknown
npm ci
npm run build
node --experimental-wasm-jspi scripts/benchmark-demo-models.mjs audio "$work/wav"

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

#### Run WhisperServer in WSL2

In WSL2, open the same checkout on the mounted Windows drive. Set `WS` to the extracted Linux console directory. The [runner](../scripts/demo-native/run.py) verifies the audio and speech pack before running the CLI with `--benchmark 3`. It checks that the reported device is CUDA and saves the original timing JSON.

```sh
set -e
work=target/demo-native
for model in tinyasr-fast tinyasr
do
  python3 scripts/demo-native/run.py "$model" "$WS/TinyASRModels/en-ru-uk.tzf" \
    "$work/wav" "$work/runs/$model" --exe "$WS/whisper-server"
done
```

#### Build whisper.cpp

Return to PowerShell. The patch adds timing only.

```powershell
$cpp = "$work/whisper.cpp"
git clone -c core.autocrlf=false --depth=1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp.git $cpp
git -C $cpp apply "$PWD/scripts/demo-native/whisper.patch"
cmake -G Ninja -S $cpp -B "$cpp/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=89 -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON
cmake --build "$cpp/build" --target whisper-cli --parallel 4
$whisper = "$cpp/build/bin/whisper-cli.exe"
```

#### Run the other models and score the transcripts

Use the same idle GPU for every command. The [runner](../scripts/demo-native/run.py) checks the pinned files before inference. For GigaAM this includes its Python model code. Each call creates a new output directory. It records every run's UTF-8 text and a separate timing record. The last command reads the books only after all recognition has finished.

```powershell
$env:OMP_NUM_THREADS = '4'
$env:MKL_NUM_THREADS = '4'
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
$run = 'scripts/demo-native/run.py'
& $py $run whisper-turbo "$work/models/ggml-large-v3-turbo.bin" "$work/wav" "$work/runs/whisper-turbo" --exe $whisper
& $py $run whisper-large "$work/models/ggml-large-v3.bin" "$work/wav" "$work/runs/whisper-large" --exe $whisper
& $py $run gigaam "$work/gigaam" "$work/wav" "$work/runs/gigaam"
& $py $run parakeet "$work/parakeet" "$work/wav" "$work/runs/parakeet"
node scripts/benchmark-demo-models.mjs score "$work/wav" "$work/runs" | Set-Content -Encoding ascii "$work/scores.csv"
```

Use the `ms` column for the native ranking. [Regression tests](../tests/wer.test.mjs) check the median times, WER, input hashes and the full Whisper control.
