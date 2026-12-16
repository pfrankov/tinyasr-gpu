"""Optional whole-device GPU activity from the Apple graphics driver."""

import re
import statistics
import subprocess
import threading
import time
from contextlib import contextmanager


def _sample():
    proc = subprocess.run(
        ["/usr/sbin/ioreg", "-r", "-c", "AGXAccelerator", "-l", "-w", "0"],
        check=True,
        stdout=subprocess.PIPE,
        timeout=4,
    )
    values = re.findall(rb'"Device Utilization %"\s*=\s*(\d+)', proc.stdout)
    if len(values) != 1 or not 0 <= int(values[0]) <= 100:
        raise RuntimeError("The Apple GPU utilization counter is unavailable. Omit --monitor.")
    return time.time(), int(values[0])


def summarize(samples, runs):
    values = [
        v for ts, v in samples if any(r["started"] <= ts <= r["started"] + r["sec"] for r in runs)
    ]
    return {
        "samples": len(values),
        "mean_busy_percent": statistics.mean(values) if values else None,
        "scope": "system",
        "counter": "AGXAccelerator Device Utilization %",
    }


@contextmanager
def sampling(enabled):
    samples = []
    if not enabled:
        yield samples
        return
    samples.append(_sample())
    stop = threading.Event()
    errors = []

    def run():
        try:
            while not stop.wait(0.25):
                samples.append(_sample())
        except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
            errors.append(exc)

    worker = threading.Thread(target=run, daemon=True)
    worker.start()
    try:
        yield samples
    finally:
        stop.set()
        worker.join()
    if errors:
        raise RuntimeError("Failed to sample the Metal device") from errors[0]
