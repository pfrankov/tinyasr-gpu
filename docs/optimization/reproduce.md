# Reproduce the optimization measurements

Use the same physical device for both builds and finish one timing job before starting another on that device. The [report](README.md) identifies datasets, timing boundaries and limitations. Examples below use Bash from the repository root.

## Two builds

Keep the runner from the current checkout for both sides. The temporary worktree only supplies the old runtime. Record the full revisions, use a clean working tree and save output outside the checkout. Give each build its own Cargo target directory. A shared directory can reuse a stale module when archived sources have older timestamps.

```sh
set -euo pipefail
root=$PWD
trial=$(mktemp -d)
git rev-parse HEAD
git worktree add --detach "$trial/base" 63a552c58f1c13c82a405f557903b12fdbe02f42
npm ci --no-audit --no-fund
CARGO_TARGET_DIR="$root/target" npm run build
(cd "$trial/base" && npm ci --no-audit --no-fund && CARGO_TARGET_DIR="$PWD/target" npm run build)
sha256sum "$root/dist/tinyasr_bg.wasm" "$trial/base/dist/tinyasr_bg.wasm"
export BASELINE_DIR="$trial/base/dist"
export CANDIDATE_DIR="$root/dist"
export CHROME_CHANNEL=chrome
```

See [setup](../../README.md#quick-start) for Rust, Node and the WASM target. Use the same Chrome channel throughout. The browser can fetch the selected pinned speech model. For offline runs set `TINYASR_MODELS_DIR` to a directory containing the matching verified `.tzf.gz` archives. The English, Russian and Ukrainian runs use `en-ru-uk.tzf.gz`. German and French use `fr-de.tzf.gz`.

The measured builds used Rust 1.100.1, Node 24.16.0, wasm-pack 0.15.1 and Playwright 1.66.0. Separate clean builds on macOS 27.2.1 reproduced these SHA-256 digests for `tinyasr_bg.wasm`. A different compiler or build host may produce a different binary. Check the resulting transcripts as well.

| Build | WASM SHA-256 |
| --- | --- |
| 63a552c | `b7858088912effce9665962d8c79652107aeb4eec91077fd5ec065437fc3a7cb` |
| Updated | `6ce9d69bc45b5ea8b3acee3f93d8bf9f41901b5953300545d413772191ea4b6d` |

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

Set `LANGUAGE_CODE` to `uk`, `en`, `fr` or `de` and use the corresponding data for the other tests. Set `BEAM=4` for Improve, `DICTIONARY=tests/fixtures/recognition-dictionary.txt` for the 48-entry list or both. Use a new `SEGMENT_DIR` for each combination. For CPU set `BACKEND=cpu`. The script rejects incomplete timelines, reversed word times and unexpected changes between repeats of the same version.

The scorer uses the native NFKC, lowercase, `ё` to `е` and word normalization rules. WER uses normalized words. CER uses the joined normalized characters without spaces. Each rate has its own alignment. Edits go to the aligned reference position, with a final insertion assigned to the last clip.

For the paired intervals, resample blocks of ten adjacent reference clips with replacement 5,000 times using seed 71. Both versions use the same draws. We report the 2.5th and 97.5th percentiles of each change in percentage points. These descriptive intervals depend on the alignment and the chosen order. Speakers can appear in several blocks.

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

With `SEGMENT_DIR`, each build must preserve its own complete output across repeats and all delay patterns. Without it, the runner additionally requires identical output **between** builds. To isolate scheduling we used a separate control with the same Russian cuts. The following commands reproduce that control in the disposable worktree after the comparisons above. They change only the half-width of the energy measurement for this Russian input. The control keeps the original media and scheduling code.

```sh
"$py" - "$trial/base/src/audio.rs" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
src = path.read_text()
for a, b in [('3 * BLOCK', '5 * BLOCK'), ('(start - 3)', '(start - 5)'),
             ('(stop + 3)', '(stop + 5)'), ('.windows(6)', '.windows(10)')]:
    assert a in src
    src = src.replace(a, b)
path.write_text(src)
PY
(cd "$trial/base" && CARGO_TARGET_DIR="$PWD/target" npm run build)
LANGUAGE_CODE=ru node scripts/benchmark-web-queue.mjs "$trial/queue.wav" 9 > "$trial/queue-same-cuts.jsonl"
git -C "$trial/base" restore -- src/audio.rs
```

Both transcribers use one tab and the same input. Each gets a warm-up. Odd pairs run control then candidate, even pairs reverse the order and the list of modes. Each mode starts delaying reads at byte 2,097,152. `fast` has no delay. `stall` holds the first such request for 400 ms. `paced` adds 45 ms per request. `bandwidth` serializes transfers on one simulated link taking 90 ms/MiB. `mixed` adds 15 ms per request plus a shared link taking 60 ms/MiB. The link budget remains shared when reads overlap. The source is a local Blob. These controlled pauses are independent of model downloads.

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
for side in base current
do
  if [ "$side" = base ]; then
    export PYTHONPATH="$trial/base/native"
  else
    export PYTHONPATH="$root/native"
  fi
  "$python" -c 'import tinyasr_cuda as t; print(t.__version__, t.__file__)'
  "$python" scripts/benchmark-cuda-stream.py --model "$model" --audio "$wav" \
    --batches 1 8 32 128 --steps 320 --runs 9 \
    --score .cache/fleurs-dev --score .cache/fleurs-test --output "$trial/$side-stream"
  "$python" scripts/benchmark-cuda-groups.py --model "$model" --corpus .cache/fleurs-dev \
    --sizes 1 8 32 128 256 --rounds 17 --ordered --output "$trial/$side-groups"
  "$python" scripts/profile-cuda-stream.py --model "$model" --graphs "$trial/$side-graphs"
done
for split in dev test
do
  cmp "$trial/base-stream/fleurs-$split.jsonl" "$trial/current-stream/fleurs-$split.jsonl"
done
for n in 1 8 32 128 256
do
  cmp "$trial/base-groups/$n.jsonl" "$trial/current-groups/$n.jsonl"
done
unset PYTHONPATH
```

Check the reported source hashes, model and input digests before comparing `summary.json`. Repeat the timing pass in reverse order in fresh directories. Start from the same reset state for each clip. The stream runner accepts 1–20 repetitions, 16–2,000 updates and up to 16 distinct lane counts from 1 to 256. Its FLEURS scoring mode requires lane count 1. The group runner uses a seeded sequence of full preloaded groups and includes partial final groups in its independent ordered score. Use the [offline file protocol](../../native/docs/benchmark.md#running-a-cuda-case-manually) for the complete input queue.

To include reading and publishing the whole one-hour file, use the CLI instead of the RAM benchmark. Each invocation prints JSON with its setup time, timed replay (`sec`), total and update latency. The files contain the actual words and emission times.

```sh
for run in 1-base 1-current 2-current 2-base 3-base 3-current
do
  case "$run" in
    *-base) package="$trial/base/native" ;;
    *) package="$root/native" ;;
  esac
  PYTHONPATH="$package" native/.venv/bin/tinyasr-cuda stream "$wav" "$trial/$run.jsonl" \
    --device cuda --model "$model" > "$trial/$run.json"
  cmp "$trial/1-base.jsonl" "$trial/$run.jsonl"
done
```

For Nsight Systems, run one side at a time with the same `PYTHONPATH` as above. The profile caches encoder outputs, verifies a warm replay, resets the decoder and brackets 32 updates at eight lanes. Keep profiler instrumentation out of speed measurements.

```sh
PYTHONPATH="$root/native" nsys profile --capture-range=cudaProfilerApi --capture-range-end=stop \
  --sample=none --cpuctxsw=none --trace=cuda,nvtx --cuda-graph-trace=node --stats=true \
  --output="$trial/decoder" "$python" scripts/profile-cuda-stream.py --model "$model" --audio "$wav"
```

Use `git worktree remove "$trial/base"` when done. The comparison data and the evaluation environment remain in `$trial`.
