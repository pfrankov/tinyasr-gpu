"""Recognize Russian speech with TinyASR on NVIDIA CUDA or Apple Silicon."""

import argparse
import json
import os
import sys
from pathlib import Path

from . import __version__
from .backend import DEVICES, PROFILES, config_for, initialize, resolve_device
from .config import Config
from .weights import CACHE, PATH

PROG = "tinyasr-cuda" if Path(sys.argv[0]).name == "tinyasr-cuda" else "tinyasr-ru"

HELP = {
    "batch": "Maximum number of clips per encoder call",
    "seconds": "Maximum padded audio seconds per encoder call",
    "decode": "Maximum clips per decoder group",
    "window": "Clips to sort together before batching",
    "chunk": "Clip length limit in seconds, 8 to 40",
    "workers": "Number of CPU audio readers",
    "prefetch": "Approximate upper bound for reader lookahead in audio seconds",
}


def parser():
    p = argparse.ArgumentParser(prog=PROG, description=__doc__)
    p.add_argument("--version", action="version", version=__version__)
    commands = p.add_subparsers(dest="command", required=True)
    fetch = commands.add_parser(
        "fetch", help="Verify or download the pinned en-ru-uk.tzf checkpoint"
    )
    fetch.add_argument("--model", type=Path, default=PATH)
    corpus = commands.add_parser("corpus", help="Prepare a pinned public Russian dataset")
    corpus.add_argument(
        "name", choices=("balalaika-wav", "balalaika-flac", "fleurs-test", "fleurs-dev")
    )
    corpus.add_argument(
        "output", type=Path, help="Fresh directory for audio, manifest and references"
    )
    corpus.add_argument("--cache", type=Path, default=CACHE / "corpora")
    corpus.add_argument("--offline", action="store_true", help="Require all archives in the cache")
    check = commands.add_parser("verify", help="Check a prepared dataset against its manifest")
    check.add_argument("input", type=Path)
    for name, help_text in (
        ("transcribe", "Write ordered transcripts"),
        ("bench", "Measure cold and warm file queues"),
        ("stream", "Replay one mono 16 kHz file with persistent state"),
    ):
        cmd = commands.add_parser(
            name, help=help_text, formatter_class=argparse.ArgumentDefaultsHelpFormatter
        )
        cmd.add_argument(
            "input",
            type=Path,
            help="WAV/FLAC or a prepared dataset"
            if name == "bench"
            else "WAV/FLAC or one M4A via ffmpeg",
        )
        cmd.add_argument(
            "output",
            type=Path,
            help="New output directory" if name == "bench" else "Fresh UTF-8 .txt or .jsonl file",
        )
        cmd.add_argument(
            "--model", type=Path, default=PATH, help="Verified en-ru-uk.tzf checkpoint"
        )
        cmd.add_argument(
            "--device",
            choices=DEVICES,
            help="Choose an accelerator. The platform default is Metal on Apple Silicon and CUDA on Linux.",
        )
        if name != "stream":
            cmd.add_argument(
                "--profile",
                choices=PROFILES,
                default="standard",
                help="Use full-rate for 10 ms frames or fast for adaptive spacing with reduced accuracy. Both select Metal + Core ML and allow 8–16 s clips.",
            )
            for k in vars(Config()):
                cmd.add_argument(
                    "--" + k,
                    type=int,
                    default=argparse.SUPPRESS,
                    help=HELP[k] + " (automatic per device)",
                )
        if name == "bench":
            cmd.add_argument(
                "--monitor",
                action="store_true",
                help="Sample system GPU utilization (NVML on Linux, IOKit on macOS)",
            )
            cmd.add_argument(
                "--preload-pcm",
                action="store_true",
                help="Upload PCM once. Report preparation outside timed inference",
            )
            cmd.add_argument(
                "--repeat", type=int, default=3, help="Measured runs after one warm-up pass"
            )
            cmd.add_argument("--cycles", type=int, default=1, help="Complete corpus passes per run")
            cmd.add_argument(
                "--memory-fraction",
                type=float,
                default=0.32,
                help="GPU allocation budget fraction (soft on unified memory)",
            )
            cmd.add_argument(
                "--strict",
                action="store_true",
                help="Fail on empty parts, empty files or changed repeat hashes",
            )
    s = commands.add_parser("score", help="Score one JSONL pass against references.tsv")
    s.add_argument("references", type=Path)
    s.add_argument("predictions", type=Path)
    c = commands.add_parser("compare", help="Compare two single-pass JSONL transcripts")
    c.add_argument("baseline", type=Path)
    c.add_argument("predictions", type=Path)
    return p


def dataset(args):
    from .corpus import audio_digest, prepare, verify

    report = (
        verify(args.input)
        if args.command == "verify"
        else prepare(args.name, args.output, args.cache, args.offline)
    )
    print(
        json.dumps(
            {
                "dataset": report["dataset"],
                "files": len(report["files"]),
                "seconds": report["seconds"],
                "audio_sha256": audio_digest(report),
            }
        )
    )


def recognize(args):
    if not args.model.is_file():
        raise ValueError(f"Missing checkpoint {args.model}. Run {PROG} fetch first.")
    if not args.input.exists():
        raise FileNotFoundError(args.input)
    if args.output.exists():
        raise FileExistsError(args.output)
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
    fraction = getattr(args, "memory_fraction", None)
    if fraction is not None and not 0 < fraction <= 1:
        raise ValueError("Use a memory fraction between 0 and 1")
    if args.command == "bench" and args.input.is_file() and args.input.suffix.lower() == ".m4a":
        raise ValueError(
            "Benchmark prepared WAV/FLAC. For an M4A with conversion timing use transcribe."
        )
    args.device = resolve_device(args.device, getattr(args, "profile", "standard"))
    initialize(args.device, fraction)
    if args.command == "stream":
        from .files import stream_one

        return stream_one(args)
    cfg = config_for(args.device, vars(args))
    if args.command == "bench":
        from .benchmark import benchmark

        return benchmark(args, cfg)
    from .files import transcribe

    return transcribe(args, cfg)


def execute(args):
    if args.command == "fetch":
        from .weights import MODEL_SHA, prepare

        prepare(args.model)
        print(f"{MODEL_SHA}  {args.model}")
    elif args.command in {"corpus", "verify"}:
        dataset(args)
    elif args.command == "score":
        from .score import score

        print(json.dumps(score(args.references, args.predictions)))
    elif args.command == "compare":
        from .score import compare

        print(json.dumps(compare(args.baseline, args.predictions)))
    else:
        recognize(args)


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        execute(args)
    except (ValueError, TypeError, OSError, RuntimeError, ImportError) as exc:
        print(f"{PROG}: {exc}", file=sys.stderr)
        return 1
    return 0
