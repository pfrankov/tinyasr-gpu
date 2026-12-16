"""Benchmark the native encoder and decoder on one Russian PCM16 WAV.

The regular recognizer supplies the reference. Only acoustic features are
cached. Every timed pass must reproduce each original segment exactly.
"""

import argparse
from contextlib import contextmanager, nullcontext
from dataclasses import asdict
from hashlib import file_digest, sha256
import json
from pathlib import Path
from statistics import median
from time import perf_counter_ns
from unittest.mock import patch
import wave

from tinyasr_cuda import __version__, backend
from tinyasr_cuda.input_audio import SR, inputs
from tinyasr_cuda.runner import preload


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


@contextmanager
def cached_frontend(engine, queue, device, profile):
    """Keep features resident and the trained layers inside the timed region."""
    model = engine.model
    cache = {}
    if device != "cuda":
        import mlx.core as mx
    if profile == "fast":
        from tinyasr_cuda.apple import kernels
        from tinyasr_cuda.apple.split import adaptive

    # The queue owns every (pcm, lengths) pair until the benchmark ends.
    for _, groups in queue:
        for _, parts in groups:
            for _, pcm, lengths in parts:
                if profile == "fast":
                    counts, rows = adaptive(lengths, pcm.shape[1])
                    features = model.logmel(kernels.frames(pcm, lengths, model.window, counts, rows))
                else:
                    features = model.feats(pcm, lengths)
                if device != "cuda":
                    mx.eval(features)
                cache[id(pcm), id(lengths)] = features
    engine.synchronize()

    def lookup(pcm, lengths, *args):
        return cache[id(pcm), id(lengths)]

    if profile != "fast":
        with patch.object(model, "feats", lookup):
            yield
        return

    # Outer.start uses logmel(frames(...)) directly for adaptive spacing.
    # Substitute the cached result of that pair on this isolated benchmark
    # process only. Leave counts, masks, projections and Core ML untouched.
    with patch.object(kernels, "frames", lookup), patch.object(model, "logmel", lambda x: x):
        yield


def run_once(engine, queue, reference):
    ns = 0
    for (clips, groups), expected in zip(queue, reference, strict=True):
        output = [None] * len(clips)
        for group, parts in groups:
            engine.synchronize()
            start = perf_counter_ns()
            texts = engine.decoder.decode(*engine.encode(group, parts))
            engine.synchronize()
            ns += perf_counter_ns() - start
            for (i, _), text in zip(group, texts, strict=True):
                output[i] = text
        if output != expected:
            raise RuntimeError("Timed output differs from the complete reference pass")
    return ns / 1e9


def benchmark(args, frames):
    cfg = backend.config_for(args.device, vars(args))
    engine = backend.engine_for(args.device, args.model, cfg, 0.32, profile=args.profile)
    queue, _ = preload(engine, inputs(args.audio), 512 * 2**20)
    covered = 0
    for clips, _ in queue:
        for clip in clips:
            if clip.source.start + clip.start != covered:
                raise ValueError("Gap or overlap in source coverage")
            covered += len(clip.data)
    if covered != frames:
        raise ValueError("Incomplete input")

    reference = [engine.recognize(clips, groups) for clips, groups in queue]
    engine.synchronize()
    texts = [s.strip() for part in reference for s in part]
    if not texts or not all(texts):
        raise ValueError("Empty reference segments. Check the recording and chunk length.")
    with cached_frontend(engine, queue, args.device, args.profile):
        run_once(engine, queue, reference)
        times = [run_once(engine, queue, reference) for _ in range(args.repeat)]
    duration = frames / SR
    return {
        "tool": __version__, "device": args.device, "profile": args.profile,
        "card": backend.hardware(args.device, engine)["card"], "config": asdict(cfg),
        "audio_sha256": digest(args.audio), "model_sha256": digest(args.model),
        "text_sha256": sha256(" ".join(texts).encode()).hexdigest(),
        "samples": frames, "duration_s": duration, "segments": len(texts),
        "compute_s": times, "median_s": median(times), "best_s": min(times),
        "median_x": duration / median(times), "best_x": duration / min(times),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path, help="Mono 16 kHz PCM16 WAV, up to one hour")
    parser.add_argument("--device", choices=backend.DEVICES, required=True)
    parser.add_argument("--profile", choices=backend.PROFILES, default="standard")
    parser.add_argument("--model", type=Path, default=Path(".cache/en-ru-uk.tzf"))
    parser.add_argument("--repeat", type=int, choices=range(1, 12), default=7)
    parser.add_argument("--chunk", type=int, choices=range(8, 17), default=16)
    parser.add_argument("--serial", action="store_true", help="Use one clip per encoder and decoder call")
    args = parser.parse_args()
    if args.serial:
        args.batch = args.decode = 1
    backend.resolve_device(args.device, args.profile)
    with wave.open(str(args.audio), "rb") as audio:
        frames = audio.getnframes()
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (SR, 1, 2):
            parser.error("Expected mono 16 kHz PCM16 WAV")
        if not 0 < frames <= SR * 3600:
            parser.error("Input must be nonempty and at most one hour long")
    backend.initialize(args.device, 0.32)
    context = nullcontext()
    if args.device == "cuda":
        import torch

        context = torch.inference_mode()
    with context:
        print(json.dumps(benchmark(args, frames)))


if __name__ == "__main__":
    main()
