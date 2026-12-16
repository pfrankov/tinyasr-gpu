"""Benchmark complete passes, excluding setup, warm-up, validation and output hashing."""

import json
import platform
import time
from dataclasses import asdict

import numpy
import soundfile
import soxr

from . import __version__
from .backend import engine_for, hardware, memory_capacity
from .corpus import audio_digest, verify
from .download import digest
from .input_audio import inputs
from .runner import measure, preload
from .score import score
from .weights import MODEL_SHA, REVISION


def environment(device, engine):
    return {
        "tool": __version__,
        "python": platform.python_version(),
        "platform": platform.system(),
        "machine": platform.machine(),
        "numpy": numpy.__version__,
        "soxr": soxr.__version__,
        "soundfile": soundfile.__version__,
        "libsndfile": soundfile.__libsndfile_version__,
        "model_sha256": MODEL_SHA,
        "upstream": REVISION,
        **hardware(device, engine),
    }


def repeated(root, cycles):
    for _ in range(cycles):
        yield from inputs(root)


def inventory(root):
    """Match the same ordered names and source durations on every pass."""
    return [(s.name, (s.start + s.frames) / s.rate) for s in inputs(root) if s.last]


def check_output(path, expected, cycles):
    count = 0
    with path.open(encoding="utf-8") as stream:
        for i, line in enumerate(stream):
            row = json.loads(line)
            if (row["file"], row["duration_s"]) != expected[i % len(expected)]:
                raise ValueError(f"Unexpected file or duration in {path.name}, record {i + 1}")
            count += 1
    if count != len(expected) * cycles:
        raise ValueError("Incomplete output")


def execute(engine, root, out, name, expected, cycles, queue):
    path = out / f"{name}.jsonl"
    row = measure(engine, repeated(root, cycles), path, queue=queue, cycles=cycles)
    check_output(path, expected, cycles)
    result = dict(**row, tag=name, cycles=cycles, output=path.name, sha256=digest(path))
    print(json.dumps(result), flush=True)
    return result


def summarize(rows):
    elapsed = sum(row["sec"] for row in rows)
    nonempty = sum(row["nonempty_audio_s"] for row in rows)
    speed = nonempty / elapsed
    return {
        "audio_s": sum(row["audio_s"] for row in rows),
        "nonempty_audio_s": nonempty,
        "elapsed_s": elapsed,
        "per_min": speed / 60,
        "per_hour": speed,
        "per_day": speed * 24,
        "all_files_nonempty": all(row["empty"] == 0 for row in rows),
        "all_parts_nonempty": all(row["empty_parts"] == 0 for row in rows),
        "identical_measured_outputs": len({row["sha256"] for row in rows}) == 1,
    }


def compare_initial(first, runs):
    """Only a measured single pass has the same grouping as the initial pass."""
    if any(row["cycles"] != 1 for row in runs):
        return None
    return all(r["sha256"] == first["sha256"] for r in runs)


def benchmark(args, config):
    if not 1 <= args.repeat <= 50 or not 1 <= args.cycles <= 80 or args.repeat * args.cycles > 160:
        raise ValueError("Use 1–50 repeats, 1–80 cycles and at most 160 measured passes")
    if args.output.exists():
        raise FileExistsError(args.output)
    root = args.input
    dataset = {}
    if (root / "manifest.json").is_file() and (root / "audio").is_dir():
        info = verify(root)
        dataset = {
            "name": info["dataset"],
            "revision": info["revision"],
            "audio_sha256": audio_digest(info),
            "references_sha256": info["references_sha256"],
        }
        root = root / "audio"
    expected = inventory(root)
    args.output.mkdir(parents=True, exist_ok=False)
    t0 = time.perf_counter()
    engine = engine_for(args.device, args.model, config, args.memory_fraction, profile=args.profile)
    setup = time.perf_counter() - t0
    queue = None
    preparation = {}
    if args.preload_pcm:
        budget = int(memory_capacity(args.device) * args.memory_fraction / 2)
        queue, preparation = preload(engine, inputs(root), min(budget, 3 * 2**30))
    first = execute(engine, root, args.output, "initial", expected, 1, queue)
    if args.device == "cuda":
        from . import monitor
    else:
        from .apple import monitor

    with monitor.sampling(args.monitor) as samples:
        runs = [
            execute(engine, root, args.output, f"run-{i + 1:02d}", expected, args.cycles, queue)
            for i in range(args.repeat)
        ]
    report = dict(
        **environment(args.device, engine),
        config=asdict(config),
        profile=args.profile,
        dataset=dataset,
        input_mode="gpu_pcm" if queue is not None else "files",
        preparation=preparation,
        memory_fraction=args.memory_fraction,
        setup_s=setup,
        initial=first,
        initial_matches_measured=compare_initial(first, runs),
        measured=runs,
        **summarize(runs),
    )
    if args.monitor:
        report["nvml" if args.device == "cuda" else "metal_monitor"] = monitor.summarize(
            samples, runs
        )
    if dataset:
        metrics = score(args.input / "references.tsv", args.output / "initial.jsonl")
        field = (
            "quality" if dataset["name"].startswith("fleurs") else "machine_reference_disagreement"
        )
        report[field] = metrics
        if report["initial_matches_measured"] is False:
            report["changed_passes"] = {
                row["tag"]: score(args.input / "references.tsv", args.output / row["output"])
                for row in runs
                if row["sha256"] != first["sha256"]
            }
    path = args.output / "summary.json"
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(summarize(runs)))
    if args.strict and (
        report["initial_matches_measured"] is False
        or not all(
            report[k]
            for k in ("all_files_nonempty", "all_parts_nonempty", "identical_measured_outputs")
        )
    ):
        raise ValueError(
            "Strict checks failed. See summary.json for empty results or changed text."
        )
