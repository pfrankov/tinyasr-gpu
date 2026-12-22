# Reproduce the optimization measurements

Run one workload at a time. The [input manifest](inputs.csv) records the
archive, transcript and mono waveform digests. See [setup](../../README.md#quick-start)
for Rust, Node and the WASM target. These steps start at the project root.

```sh
set -euo pipefail
root=$PWD
trial=$(mktemp -d)
npm ci --no-audit --no-fund
npm run build
export CHROME_CHANNEL=chrome
export CANDIDATE_DIR="$root/dist"
```

The optional browser queue and draft experiments compare two parameter
settings in one browser. Supply the built control directory in `BASELINE_DIR`
and keep the same decoder, model, browser and input for both. For absolute
timings on one site use the [single-site commands](../benchmarks.md#browser-sdk).
The CUDA commands below need only the native package.

## Continuous accuracy

Prepare the two Russian splits with the [native package](../../native/README.md#install-from-source). These examples keep the full dataset name in each directory so the CUDA transcripts also use that name.

```sh
native/.venv/bin/tinyasr-ru corpus fleurs-test .cache/fleurs-test
native/.venv/bin/tinyasr-ru corpus fleurs-dev .cache/fleurs-dev
```

For the other locales use the [same Google FLEURS revision](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data). Under `data/LOCALE` take `SPLIT.tsv` as `references.tsv` and the WAV files from `audio/SPLIT.tar.gz` as `audio/*.wav`. Check each archive and reference file against [inputs.csv](inputs.csv). The last column hashes the joined mono samples as little-endian float32, excluding the WAV header.

The evaluation environment uses RapidFuzz only to locate edits for the report. The recognizer does not import it. One call creates a new pair of transcripts. Keep those files private when testing your own recordings.

```sh
uv venv --python 3.12 "$trial/eval"
py="$trial/eval/bin/python"
uv pip install --python "$py" numpy==2.3.4 soundfile==0.13.1 rapidfuzz==3.14.3
data="$root/.cache/fleurs-test"
"$py" scripts/benchmark-boundaries.py --verify "$data/references.tsv" join "$data/audio" "$trial/joined.wav"
LANGUAGE_CODE=ru SEGMENT_DIR="$trial/ru" node scripts/benchmark-web-queue.mjs "$trial/joined.wav" 5 > "$trial/ru.jsonl"
"$py" scripts/benchmark-boundaries.py --verify "$data/references.tsv" score "$trial/ru" "$trial/joined.wav"
```

Set `LANGUAGE_CODE` to `uk`, `en`, `fr` or `de` and use the corresponding data for the other tests. Set `BEAM=4` for the four-path control, `DICTIONARY=tests/fixtures/recognition-dictionary.txt` for the 48-entry list or both. Use a new `SEGMENT_DIR` for each combination. For CPU set `BACKEND=cpu`. The script rejects incomplete timelines, reversed word times and unexpected changes between repeats of the same version.

The scorer uses the native NFKC, lowercase, `ё` to `е` and word normalization rules. WER uses normalized words. CER uses the joined normalized characters without spaces. Each rate has its own alignment. Edits go to the aligned reference position, with a final insertion assigned to the last clip.

For the paired intervals, resample blocks of ten adjacent reference clips with replacement 5,000 times using seed 71. Use the same draws for each condition. We report the 2.5th and 97.5th percentiles of each change in percentage points. These descriptive intervals depend on the alignment and the chosen order. Speakers can appear in several blocks.

### Check the chosen window on additional recordings

We fixed the two candidate widths before this check. It uses every clip in the Russian and Ukrainian FLEURS `train` splits solely for evaluation. For each language, put `train.tsv` under `$root/.cache/LOCALE` and its WAVs in `audio/`. Verify `audio/train.tar.gz` against the corresponding `archive_sha256` in [inputs.csv](inputs.csv). The four rows for each language share one archive. Each row has a separate TSV and waveform digest.

The following creates four recordings per language, each about two hours long. Sorting by filename as a string and taking every fourth entry keeps the procedure deterministic. Write one LF after each row. Use the original baseline before applying the scheduling-only control below.

```sh
for locale in ru_ru uk_ua
do
  data="$root/.cache/$locale"
  "$py" - "$data/train.tsv" "$trial/$locale" <<'PY'
from pathlib import Path
import sys
rows = sorted(Path(sys.argv[1]).read_text(encoding="utf-8").splitlines(),
              key=lambda line: line.split("\t")[1])
for i in range(4):
    part = Path(sys.argv[2], str(i))
    part.mkdir(parents=True)
    (part / "references.tsv").write_bytes(("\n".join(rows[i::4]) + "\n").encode())
PY
  for i in 0 1 2 3
  do
    p="$trial/$locale/$i"
    "$py" scripts/benchmark-boundaries.py --verify "$p/references.tsv" join "$data/audio" "$p/joined.wav"
    LANGUAGE_CODE="${locale%_*}" BEAM=1 BACKEND=webgpu SEGMENT_DIR="$p/segments" \
      node scripts/benchmark-web-queue.mjs "$p/joined.wav" 1 > "$p/run.jsonl"
    "$py" scripts/benchmark-boundaries.py --verify "$p/references.tsv" score "$p/segments" "$p/joined.wav" > "$p/results.json"
  done
done
```

For each language, sum the four edit counts and divide by the sum of the four reference lengths. Calculate word and character rates separately. For pooled intervals, concatenate the block counts and reference sizes in part order, retaining each part's last partial block. Resample this combined list using the same seed and draw count as above. The check used one warm-up and one scored pass per build, with matching segment digests. Timing columns for these recordings are empty because other tests shared the machine.

## Browser queue

Use the first 300 seconds of the joined **Russian dev** split. Convert the float waveform to PCM16 through libsndfile. The measured WAV has SHA-256 `f42aca32adca9d2ff70590cdf629f0e622d5850ede1df69f7f9c9e831e555c19`.

```sh
data="$root/.cache/fleurs-dev"
"$py" scripts/benchmark-boundaries.py --verify "$data/references.tsv" join "$data/audio" "$trial/dev.wav"
"$py" - "$trial/dev.wav" "$trial/queue.wav" <<'PY'
import soundfile as sf
import sys
samples, sr = sf.read(sys.argv[1], frames=300*16000, dtype='float32')
sf.write(sys.argv[2], samples, sr, subtype='PCM_16')
PY
LANGUAGE_CODE=ru SEGMENT_DIR="$trial/queue" node scripts/benchmark-web-queue.mjs "$trial/queue.wav" 9 --delays > "$trial/queue.jsonl"
LANGUAGE_CODE=en node scripts/benchmark-web-queue.mjs web/example-en.opus 9 --fast-only > "$trial/hour.jsonl"
```

The queue runner records both outputs for independent scoring. It checks that
each parameter setting preserves its own transcript across all read schedules.
Run with `SEGMENT_DIR` to save both segment lists. Verify identical input hashes
and the exact same cut detector when testing only read scheduling.

`elapsedMs` covers the warmed SDK call. `computeMs` is the measured recognition work. `firstMs` and `secondMs` track segment callbacks. `p50`, `p95` and `p99` describe the wait between the waveform and the matching text. The reported percentage is the median of the paired changes. It can differ from the change between the two absolute medians.

## Live microphone input

Compare only the preview logic on the same compiled WASM, detector and repeated 5.4-second speech fixture. The runner reproduces one minute of input in 512 ms steps, calls the real filter bank and checks every draft and committed interval. The other tests use full recognition. They also exercise stalled reads, playback, speaker updates and microphone cancellation with local test audio.

```sh
node scripts/benchmark-live-drafts.mjs > "$trial/drafts.jsonl"
REQUIRE_WEBGPU=1 node tests/streaming.mjs
node tests/live-sdk.mjs
CPU=1 node tests/live-sdk.mjs
node tests/microphone-live.mjs
node tests/microphone-hour.mjs
```

## CUDA on Linux x86-64

Use an NVIDIA machine with the [pinned Python environment](../../native/README.md#linux). Only the native tests need CUDA. Prepare verified FLEURS dev/test directories with `tinyasr-cuda corpus` and use one [reference PCM16 WAV](../benchmarks.md#specialized-native-backends) for both runs. Verify its SHA-256 and the model against [cuda-environment.json](cuda-environment.json). FFmpeg versions can differ by one PCM unit.

```sh
python="$root/native/.venv/bin/python"
model="$root/.cache/en-ru-uk.tzf"
wav="$root/.cache/ru-1h.wav"
export CUDA_VISIBLE_DEVICES=0
export PYTHONPATH="$root/native"
"$python" scripts/benchmark-cuda-stream.py --model "$model" --audio "$wav" \
  --batches 1 8 32 128 --steps 320 --runs 9 \
  --score .cache/fleurs-dev --score .cache/fleurs-test --output "$trial/stream"
"$python" scripts/benchmark-cuda-groups.py --model "$model" --corpus .cache/fleurs-dev \
  --sizes 1 8 32 128 256 --rounds 17 --ordered --output "$trial/groups"
"$python" scripts/profile-cuda-stream.py --model "$model" --graphs "$trial/graphs"
```

Check the [source, model and audio digests](cuda-environment.json) and each
lane's output before comparing throughput. The stream test holds PCM in
memory. The CLI adds reads, finalization and JSONL output.

```sh
for run in 1 2 3
do
  native/.venv/bin/tinyasr-cuda stream "$wav" "$trial/stream-$run.jsonl" \
    --device cuda --model "$model" > "$trial/stream-$run.json"
  cmp "$trial/stream-1.jsonl" "$trial/stream-$run.jsonl"
done
```

For a decoder profile, use the same `PYTHONPATH` and checkpoint. Keep
profiling separate from the timing runs.

```sh
PYTHONPATH="$root/native" nsys profile --capture-range=cudaProfilerApi --capture-range-end=stop \
  --sample=none --cpuctxsw=none --trace=cuda,nvtx --cuda-graph-trace=node --stats=true \
  --output="$trial/decoder" "$python" scripts/profile-cuda-stream.py --model "$model" --audio "$wav"
```
