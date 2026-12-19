"""CUDA request-group benchmark, including packing, encoder and text assembly."""

import argparse
import hashlib
import json
from dataclasses import asdict
from pathlib import Path
from time import perf_counter

import numpy as np
from cuda_report import describe
from tinyasr_cuda import backend
from tinyasr_cuda.batching import batches
from tinyasr_cuda.config import Config
from tinyasr_cuda.input_audio import SR, inputs, prepare
from tinyasr_cuda.score import score


def elapsed(start):
    return (perf_counter() - start) * 1000


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model", type=Path, required=True)
    p.add_argument("--corpus", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--sizes", nargs="+", type=int, default=[1, 8, 32, 128, 256])
    p.add_argument("--rounds", type=int, default=15)
    p.add_argument("--ordered", action="store_true")
    args = p.parse_args()
    if not 1 <= args.rounds <= 100 or not all(1 <= b <= 768 for b in args.sizes):
        p.error("Expected 1–100 rounds and 1–768 clips per request")
    if len(args.sizes) > 16 or len(set(args.sizes)) != len(args.sizes):
        p.error("Use at most 16 distinct group sizes")
    args.output.mkdir(parents=True)
    backend.initialize("cuda")

    cfg = Config()
    report = {
        **describe(args.model, [args.corpus]),
        "config": asdict(cfg),
        "seed": 71,
        "groups": [],
    }
    clips = [c for s in inputs(args.corpus / "audio") for c in prepare(s, cfg.chunk)]
    start = perf_counter()
    engine = backend.engine_for("cuda", args.model, cfg, 0.32)
    initialized = elapsed(start)
    for n in args.sizes:
        groups = [clips[i : i + n] for i in range(0, len(clips), n)]
        full = len(clips) // n
        if not full:
            raise ValueError(f"Only {len(clips)} input clips for a group of {n}")
        engine.synchronize()
        engine.reset_peak()
        start = perf_counter()
        engine.recognize(groups[0])
        engine.synchronize()
        cold = elapsed(start)
        # Sample full groups with the same seed for both implementations.
        rng = np.random.default_rng(71)
        times, sizes, hashes = [], [], []
        padded = 0
        for i in rng.integers(0, full, args.rounds):
            group = groups[i]
            duration = sum(len(c.data) for c in group)
            sizes.append(duration / SR)
            items = sorted(enumerate(group), key=lambda p: len(p[1].data))
            for j in range(0, len(items), cfg.decode):
                for _, part in batches(items[j : j + cfg.decode], cfg):
                    padded += len(part[-1][1].data) * len(part)
            start = perf_counter()
            result = engine.recognize(group)
            engine.synchronize()
            times.append(elapsed(start))
            hashes.append(hashlib.sha256(json.dumps(result).encode()).hexdigest())
        row = {
            "group": n,
            "setup_ms": initialized,
            "first_ms": cold,
            "times_ms": times,
            "audio_s": sum(sizes),
            "padding": 1 - sum(sizes) * SR / padded,
            "rate": sum(sizes) * 1000 / sum(times),
            "hashes": hashes,
            "p50": float(np.percentile(times, 50)),
            "p95": float(np.percentile(times, 95)),
            "p99": float(np.percentile(times, 99)),
            **engine.memory(),
        }
        if args.ordered:
            # Independently scored pass keeps timing free of instrumentation.
            file = args.output / f"{n}.jsonl"
            with file.open("x", encoding="utf-8") as f:
                text = []
                for current in groups:
                    for clip, part in zip(current, engine.recognize(current), strict=True):
                        text.append(part)
                        if clip.final:
                            print(
                                json.dumps(
                                    {"file": clip.source.name, "text": " ".join(text).strip()},
                                    ensure_ascii=False,
                                ),
                                file=f,
                            )
                            text = []
            row["quality"] = score(args.corpus / "references.tsv", file)
        print(
            n,
            round(cold, 2),
            round(row["p50"], 3),
            round(row["rate"], 2),
            round(row["gpu_peak_mib"]),
            (row.get("quality") or {}).get("wer"),
            flush=True,
        )
        report["groups"].append(row)
        (args.output / "summary.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
