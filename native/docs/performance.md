# Offline performance on Apple Silicon

Use the [Mac installation](../README.md) with the pinned dependencies.
Both offline profiles select `metal-ane`. An explicit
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
short clips may leave the pipeline partly empty. Measure on your own device.

## Speed and accuracy

Time the two profiles on the same input and after a complete warm-up. The long-form
queue has 193 files totaling 32,645.547 seconds. FLEURS uses separate short clips.
Score each complete transcript against its own reference. Changing frame spacing
can affect both word errors and the number of empty clips.

For a repeatable comparison, record `elapsed_s`, `nonempty_audio_s`,
`initial_matches_measured`, the number of empty parts and the score. Inspect
the output if a faster run omitted speech.

## Pipeline and cost

Both profiles reuse the pinned checkpoint, all six stacks and the greedy TDT
decoder. No output, embedding or transcript is reused. The [pipeline](../tinyasr_cuda/apple/split.py)
overlaps three stages with a bounded queue.

1. Metal computes log mel features, the embedding and stacks 0 and 1.
   [Metal tiles](../tinyasr_cuda/apple/tiles.py) fuse parts of the projections.
2. [Core ML](../tinyasr_cuda/apple/central.py) runs stacks 2 through 4 with
   time contiguous and 1×1 projections. See [Apple's layout guide](https://machinelearning.apple.com/research/neural-engine-transformers).
   The plan must prefer the Neural Engine for convolutions. Core ML can also use the CPU.

3. Metal runs the last stack, projection and decoder.

`full-rate` keeps the standard 10 ms frame step. `fast` distributes 25 ms
windows across each clip. The number of windows is capped at 519 up to 10 s
and 775 above 10 s. At 16 kHz successive centers are at most 331 samples
apart. All input samples lie within the windows. The sparser timeline
changes the model input and can change the text. Both the numerator and clip durations exclude padding.

| Profile | Clips/batch | Padded seconds/batch | Core ML batch | Time rows |
|---|---:|---:|---:|---|
| fast | 16 | 256 | 8 | 256, 384 |
| full-rate | 8 | 128 | 4 | 512, 640, 800 |

Both use four readers and a 768-clip sorting window. The fast decoder groups up to
768 independent clips in a single call. A smaller explicit `--window` also limits the
automatic fast group. An explicit `--decode` must fit the window. Full-rate
keeps groups of up to 384. The clip limit accepts 8 through 16 s. Changes
to batch shapes or segmentation can change the text.

The [compiler cache](../tinyasr_cuda/apple/compiled.py) lives under
`$XDG_CACHE_HOME/tinyasr-cuda-ru/coreml` or `~/.cache/tinyasr-cuda-ru/coreml`.
The key includes the checkpoint, conversion sources, Core ML Tools version,
OS and architecture. Later starts verify the files before loading.
See `coreml.plans[].cache_hit` and `setup_s` in the summary.

### Larger queues and sensitivity to load

Use `--preload-pcm` to measure computation on a packed queue. A file run also
tests storage and the reader threads. Monitor other GPU users and record memory
pressure. Large batches can change floating-point rounding and decoder choices.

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
