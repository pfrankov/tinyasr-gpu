"""Reproduce the included benchmarks or recheck previously generated JSONL files."""

import argparse
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path

from tinyasr_cuda.backend import DEVICES, PROFILES, resolve_device
from tinyasr_cuda.corpus import audio_digest, verify
from tinyasr_cuda.download import digest
from tinyasr_cuda.score import score
from tinyasr_cuda.weights import CACHE, MODEL_SHA, PATH, prepare

REFERENCE = Path(__file__).resolve().parent / "benchmarks"
CASES = {
    "wav": "balalaika-wav",
    "resident": "balalaika-wav",
    "test": "fleurs-test",
    "dev": "fleurs-dev",
}


def reference(device, case, profile="standard"):
    folder = REFERENCE if device == "cuda" else REFERENCE / device
    if profile != "standard":
        folder = folder / profile
    return json.loads((folder / f"{case}.json").read_text(encoding="utf-8"))


def options(device, case, profile="standard"):
    """The recorded pass count and queue mode are part of the benchmark."""
    ref = reference(device, case, profile)
    flags = [
        "--device",
        device,
        "--profile",
        profile,
        "--repeat",
        str(len(ref["measured"])),
        "--cycles",
        str(ref["measured"][0]["cycles"]),
    ]
    if case in ("wav", "resident"):
        flags.append("--strict")
    if case == "resident":
        flags.append("--preload-pcm")
    return flags


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_transcript(path, observed, expected):
    require(digest(path) == observed["sha256"], f"{path} changed after recognition")
    for field in ("files", "empty", "parts", "empty_parts", "cycles", "output"):
        require(observed[field] == expected[field], f"{field} differs in {path}")
    for field in ("source_samples", "valid_mel_frames", "full_rate_mel_frames"):
        if field in expected:
            require(observed[field] == expected[field], f"{field} differs in {path}")
    for field in ("audio_s", "nonempty_audio_s"):
        require(
            math.isclose(observed[field], expected[field], abs_tol=1e-5), f"Wrong {field} in {path}"
        )
    require(math.isfinite(observed["sec"]) and observed["sec"] > 0, "Invalid clock duration")
    require(
        math.isclose(observed["nonempty_audio_s"] / observed["sec"], observed["x"]),
        f"Wrong speed in {path}",
    )
    require(
        observed["sha256"] == expected["sha256"],
        f"Transcript differs for {path}. Check hardware, versions and batch shapes. See summary.json for quality.",
    )


def score_digest(metrics):
    """Pin the full scorer output independently of key order and report formatting."""
    payload = json.dumps(metrics, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(payload.encode()).hexdigest()


def check(device, case, root, out, profile="standard"):
    expected = reference(device, case, profile)
    actual = json.loads((out / "summary.json").read_text())
    require(actual.get("device") == device == expected["device"], "Wrong accelerator")
    require(actual.get("profile") == profile == expected["profile"], "Wrong profile")
    if device == "metal-ane":
        plan = actual.get("coreml", {})
        require(plan.get("stage") == expected["coreml"]["stage"], "Wrong Core ML stage")
        require(
            plan.get("compute_units") == "CPU_AND_NE"
            and plan.get("ne_preferred_convolutions", 0) > 0,
            "No Neural Engine convolution in the compute plan",
        )
    current = verify(root)
    require(
        audio_digest(current) == expected["dataset"]["audio_sha256"],
        "Prepared audio differs from the reference",
    )
    require(
        current["references_sha256"] == expected["dataset"]["references_sha256"],
        "Reference file changed",
    )
    for field in ("model_sha256", "upstream", "config", "dataset", "input_mode", "memory_fraction"):
        require(actual[field] == expected[field], f"Different {field} for {case}")
    check_transcript(out / "initial.jsonl", actual["initial"], expected["initial"])
    for row, want in zip(actual["measured"], expected["measured"], strict=True):
        check_transcript(out / want["output"], row, want)
    elapsed = sum(row["sec"] for row in actual["measured"])
    audio = sum(row["nonempty_audio_s"] for row in actual["measured"])
    for key, value in {
        "elapsed_s": elapsed,
        "nonempty_audio_s": audio,
        "audio_s": sum(r["audio_s"] for r in actual["measured"]),
        "per_min": audio / elapsed / 60,
        "per_hour": audio / elapsed,
        "per_day": audio / elapsed * 24,
    }.items():
        require(math.isclose(value, actual[key]), f"Incorrect {key}")
    field = "quality" if case in ("test", "dev") else "machine_reference_disagreement"
    metrics = score(root / "references.tsv", out / "initial.jsonl")
    require(metrics == actual[field], f"Score differs from the transcript on {case}")
    require(score_digest(metrics) == expected["score_sha256"], f"Score differs on {case}")
    print(
        f"{case} OK. {audio / 3600:.3f} audio hours in {elapsed:.3f} s ({audio / elapsed:.1f}x)",
        flush=True,
    )


def run(*args):
    subprocess.run([sys.executable, "-m", "tinyasr_cuda", *args], check=True)


def execute(case, args):
    dataset = CASES[case]
    root = args.data / dataset
    out = args.runs / case
    if not args.check_only:
        if out.exists():
            raise FileExistsError(f"Existing output {out}. Choose a new --runs directory.")
        if not root.exists():
            offline = ["--offline"] if args.offline else []
            run("corpus", dataset, root, "--cache", args.cache, *offline)
        monitor = ["--monitor"] if args.monitor and case in ("wav", "resident") else []
        run(
            "bench",
            root,
            out,
            "--model",
            args.model,
            *options(args.device, case, args.profile),
            *monitor,
        )
    check(args.device, case, root, out, args.profile)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", choices=DEVICES)
    parser.add_argument("--profile", choices=PROFILES, default="standard")
    parser.add_argument("--case", choices=(*CASES, "all"), default="all")
    parser.add_argument("--data", type=Path, default=Path("data"))
    parser.add_argument("--runs", type=Path, default=Path("runs"))
    parser.add_argument("--model", type=Path, default=PATH)
    parser.add_argument("--cache", type=Path, default=CACHE / "corpora")
    parser.add_argument("--offline", action="store_true", help="Require local model and archives")
    parser.add_argument("--check-only", action="store_true", help="No downloads or inference")
    parser.add_argument(
        "--monitor", action="store_true", help="Sample system GPU utilization for throughput cases"
    )
    args = parser.parse_args()
    args.device = resolve_device(args.device, args.profile)
    if not args.check_only:
        if args.offline:
            require(
                args.model.is_file() and digest(args.model) == MODEL_SHA,
                "Missing or invalid local model",
            )
        else:
            prepare(args.model)
    for case in CASES if args.case == "all" else [args.case]:
        execute(case, args)


if __name__ == "__main__":
    main()
