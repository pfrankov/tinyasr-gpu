# Offline performance on Apple Silicon

Use the [Mac installation](../README.md) with the pinned dependencies.
Version 0.3.0 introduced two opt-in profiles. Both select `metal-ane`. An explicit
`--device metal` or `--device cuda` conflicts with them. Use
[standard mode](apple.md) for a live stream or a quick cold start.

```bash
tinyasr-ru transcribe recording.m4a full.txt --profile full-rate
tinyasr-ru transcribe recording.m4a fast.txt --profile fast
tinyasr-ru bench recordings/ runs/custom-fast --profile fast --repeat 11 --monitor
tinyasr-ru bench recordings/ runs/resident --profile fast --preload-pcm --repeat 3
```

For peak file throughput use a queue of 16 kHz mono PCM16 WAV recordings
and the default 16 s quiet cuts. M4A needs FFmpeg. Individual files and
short clips may leave the pipeline partly empty. The defaults were measured
on a 20-core GPU M4 Pro, 48 GiB, macOS 27.3. Recheck on your hardware.

## Speed and accuracy

Each timed pass reads 193 long recordings, 32,645.547 s of audio. The file
case includes WAV reads, segmentation, feature extraction, model execution,
decoding, ordering and JSONL output. The resident case starts with packed PCM.
The ratio divides total nonempty-file audio time by total measured wall time.
A separate complete warm-up pass precedes each series. Fast WAV uses 11
timed passes. The other rows use three. The first row shows a range.
The fast WAV and FLEURS runs used 0.3.0 with `--decode 768`, now the 0.3.1
default. The full-rate measurements are from 0.3.0.

| Profile and input | Timed passes in seconds | Total seconds | Audio hours/hour | System GPU busy |
|---|---:|---:|---:|---:|
| fast [WAV](../benchmarks/metal-ane/fast/wav.json) | 5.462–5.526 | 60.430 | 5,942 | 94.1% |
| fast [resident](../benchmarks/metal-ane/fast/resident.json) | 5.235, 5.215, 5.225 | 15.675 | 6,248 | 94.0% |
| full-rate [WAV](../benchmarks/metal-ane/full-rate/wav.json) | 13.590, 13.675, 15.014 | 42.280 | 2,316 | 91.5% |
| full-rate [resident](../benchmarks/metal-ane/full-rate/resident.json) | 13.433, 13.310, 13.514 | 40.257 | 2,433 | 98.0% |

Fast resident PCM ran on 0.3.1. Reading, splitting, packing and uploading
1,056,966,848 bytes took 0.183 s outside the timed runs. The shared input
contains only waveform and lengths. Every pass recomputes all features.

All 2,600 clips produced text in each pass. The output SHA-256 matched
across the initial and timed passes, and between input modes within each
profile. The two input modes were timed separately. Their difference cannot
isolate the cost of file I/O. GPU monitoring includes all apps.

| Profile | Russian FLEURS test, 15,105 words | Test speed, 775 short files | Dev, 6,501 words |
|---|---:|---:|---:|
| fast | [1,215 errors, 8.04%](../benchmarks/metal-ane/fast/test.json) | 5,162× | [474 errors, 7.29%](../benchmarks/metal-ane/fast/dev.json) |
| full-rate | [948 errors, 6.28%](../benchmarks/metal-ane/full-rate/test.json) | 2,253× | [379 errors, 5.83%](../benchmarks/metal-ane/full-rate/dev.json) |

WER counts substitutions, deletions and insertions against normalized human
transcripts. The fast profile adds 267 edits on the test split and can omit
words. Listen to a sample of your own material before selecting it. The
long recordings have machine references. The corresponding 9.44% and 7.63%
measure disagreement with another recognizer. See [the protocol](benchmark.md).

## Pipeline and cost

Both profiles reuse the pinned checkpoint, all six stacks and the greedy TDT
decoder. No output, embedding or transcript is reused. The [pipeline](../tinyasr_cuda/apple/split.py)
overlaps three stages with a bounded queue.

1. Metal computes log mel features, the embedding and stacks 0 and 1.
   [Metal tiles](../tinyasr_cuda/apple/tiles.py) fuse parts of the projections.
2. [Core ML](../tinyasr_cuda/apple/central.py) runs stacks 2 through 4 with
   time contiguous and 1×1 projections. See [Apple's layout guide](https://machinelearning.apple.com/research/neural-engine-transformers).
   The compute plan preferred the Neural Engine for 1,157 operations including
   207 convolutions per graph. Core ML also allows CPU execution. These counts
   describe the plan and cannot measure actual ANE utilization.
3. Metal runs the last stack, projection and decoder.

`full-rate` keeps the standard 10 ms frame step. `fast` distributes 25 ms
windows across each clip. The number of windows is capped at 519 up to 10 s
and 775 above 10 s. At 16 kHz successive centers are at most 331 samples
apart. All input samples lie within the windows. The sparser timeline
changes the model input and can change the text. Across 522,328,753 source
samples per long-form pass, valid feature frames fell from 3,264,565 to
1,975,592. Both the numerator and clip durations exclude padding.

| Profile | Clips/batch | Padded seconds/batch | Core ML batch | Time rows |
|---|---:|---:|---:|---|
| fast | 16 | 256 | 8 | 256, 384 |
| full-rate | 8 | 128 | 4 | 512, 640, 800 |

Both use four readers and a 768-clip sorting window. Version 0.3.1 increases
the fast decoder group from 384 to 768. This keeps more independent clips
in a single decoder call. A smaller explicit `--window` also limits the
automatic fast group. An explicit `--decode` must fit the window. Full-rate
keeps groups of up to 384. The clip limit accepts 8 through 16 s. Changes
to batch shapes or segmentation can change the text.

The first setup with a local checkpoint took about 42 s for `fast` and 66 s
for `full-rate`. The [compiler cache](../tinyasr_cuda/apple/compiled.py) lives
under `$XDG_CACHE_HOME/tinyasr-cuda-ru/coreml` or
`~/.cache/tinyasr-cuda-ru/coreml`. Both profiles together used 473 MiB here.
The key includes the checkpoint, conversion sources, Core ML Tools version,
OS and architecture. Later starts verify the files before loading. See
`coreml.plans[].cache_hit` and `setup_s` in the summary.

## Larger queues and sensitivity to load

For the long-form data, 11 passes including repeats processed 99.750 audio
hours in 60.430 s. All 11 rates were between 5,907× and 5,977×. An
[earlier group size of 384](../benchmarks/metal-ane/fast/group-384.json)
reached 5,753× in three subsequent passes with byte-identical JSONL.
These are measurements from a shared computer. They do not isolate the
effect of a single parameter.

A [separate three-pass test](../benchmarks/metal-ane/fast/extended-wav.json)
with both limits at 1,024 averaged 6,014×. The grouping also changed. Against
the standard fast text, 175 of 193 files were identical after normalization.
The 18 other files accounted for 24 word edits across 62,507 baseline words.
The [FLEURS test run at 1,024](../benchmarks/metal-ane/fast/extended-test.json)
gave 1,216 edits (8.05% WER). Use this setting only if the extra throughput
is useful on your machine. The standard hash does not apply to this grouping.

```bash
tinyasr-ru bench data/balalaika-wav runs/larger --profile fast --window 1024 --decode 1024 --strict --repeat 3 --monitor
tinyasr-ru compare runs/fast/wav/initial.jsonl runs/larger/initial.jsonl
```

[An earlier run under heavy load](../benchmarks/metal-ane/fast/loaded.json)
on battery with 384 clips per decoder group reached only 730×. It produced
the same output as the reference. The other trials also differed in power
source and background work. Check sustained speed on your own workload.

## Reproduce the reference runs

Run from the source directory. Use a fresh output directory per profile.
The commands use the same pinned audio and transcripts for both profiles.

```bash
python reproduce.py --profile fast --runs runs/fast --monitor
python reproduce.py --profile fast --runs runs/fast --check-only
python reproduce.py --profile full-rate --runs runs/full-rate --monitor
python reproduce.py --profile full-rate --runs runs/full-rate --check-only
```

Add `--case wav` to both commands for a single long-form file test. Add
`--offline` once the verified model and prepared corpus are present.
The check compares data, configuration and transcript hashes. It allows
timings to vary. Choose `--strict` for custom long-form benchmarks only
when every clip should contain recognizable speech.
