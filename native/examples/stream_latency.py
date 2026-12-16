"""Replay a single stream at full speed. Time the first pass and warm resets separately."""

import argparse
import json
import statistics
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

from tinyasr_cuda.backend import DEVICES, default_device, initialize, stream_for
from tinyasr_cuda.download import digest
from tinyasr_cuda.files import decoded, replay
from tinyasr_cuda.weights import PATH


def run(args):
    initialize(args.device)
    start = time.perf_counter()
    stream = stream_for(args.device, args.model)
    stream.synchronize()
    setup = time.perf_counter() - start
    rows = []
    with decoded(args.input) as (source, conversion), tempfile.TemporaryDirectory() as tmp:
        for i in range(1 + args.repeat):
            stream.reset()
            stream.synchronize()
            target = Path(tmp) / f"pass-{i}.txt"
            row = replay(stream, source, SimpleNamespace(input=args.input, output=target))
            row["sha256"] = digest(target)
            rows.append(row)
    report = {
        "device": args.device,
        "setup_s": setup,
        "ffmpeg_s": conversion,
        "initial": rows[0],
        "warm": rows[1:],
        "warm_median_s": statistics.median(r["sec"] for r in rows[1:]),
        "identical_text": len({r["sha256"] for r in rows}) == 1,
    }
    if args.device == "metal-ane":
        report["coreml"] = stream.model.ane.description()
    print(json.dumps(report, indent=2))
    if not report["identical_text"] or any(r["empty"] for r in rows):
        raise SystemExit("Empty or inconsistent stream output")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input", type=Path)
    p.add_argument("--model", type=Path, default=PATH)
    p.add_argument("--device", choices=DEVICES, default=default_device())
    p.add_argument("--repeat", type=int, choices=range(1, 11), default=3)
    run(p.parse_args())
