"""Optional whole-device telemetry. Samples carry no process or hardware IDs."""

import ctypes as c
import os
import statistics
import threading
import time
from contextlib import contextmanager


class _Process(c.Structure):
    _fields_ = [
        ("pid", c.c_uint),
        ("used", c.c_ulonglong),
        ("instance", c.c_uint),
        ("compute", c.c_uint),
    ]


def _ok(code):
    if code != 0:
        raise RuntimeError(f"NVML error {code}. Verify driver access or omit --monitor.")


def _process_stats(processes, pid):
    # NVML may expose host PIDs even when the caller uses a container PID namespace.
    own = [p for p in processes if p.pid == pid]
    if len(own) != 1:
        return None, None
    memory = own[0].used
    return (None if memory == 2**64 - 1 else memory / 2**20), len(processes) - 1


def _sample(api, device):
    rates = (c.c_uint * 2)()
    temperature = c.c_uint()
    power = c.c_uint()
    processes = (_Process * 256)()
    count = c.c_uint(len(processes))
    _ok(api.nvmlDeviceGetUtilizationRates(device, c.byref(rates)))
    _ok(api.nvmlDeviceGetTemperature(device, 0, c.byref(temperature)))
    _ok(api.nvmlDeviceGetPowerUsage(device, c.byref(power)))
    _ok(api.nvmlDeviceGetComputeRunningProcesses_v3(device, c.byref(count), processes))
    memory, others = _process_stats(processes[: count.value], os.getpid())
    return (
        time.time(),
        rates[0],
        temperature.value,
        power.value / 1000,
        memory,
        others,
    )


def summarize(samples, runs):
    selected = [
        s for s in samples if any(r["started"] <= s[0] <= r["started"] + r["sec"] for r in runs)
    ]
    if not selected:
        return {"samples": 0}
    memory = [s[4] for s in selected if s[4] is not None]
    counts = [s[5] for s in selected if s[5] is not None]
    return {
        "samples": len(selected),
        "mean_busy_percent": statistics.mean(s[1] for s in selected),
        "peak_temperature_c": max(s[2] for s in selected),
        "mean_power_w": statistics.mean(s[3] for s in selected),
        "peak_process_mib": max(memory, default=None),
        "concurrent_compute_processes": max(counts) if len(counts) == len(selected) else None,
    }


@contextmanager
def sampling(enabled):
    samples = []
    if not enabled:
        yield samples
        return
    import torch

    api = c.CDLL("libnvidia-ml.so.1")
    _ok(api.nvmlInit_v2())
    try:
        # Use the visible device UUID to respect CUDA_VISIBLE_DEVICES remapping.
        handle = c.c_void_p()
        uuid = f"GPU-{torch.cuda.get_device_properties(0).uuid}".encode("ascii")
        _ok(api.nvmlDeviceGetHandleByUUID(uuid, c.byref(handle)))
        samples.append(_sample(api, handle))
        errors = []
        stop = threading.Event()

        def run():
            try:
                while not stop.wait(0.1):
                    samples.append(_sample(api, handle))
            except (OSError, RuntimeError, AttributeError) as exc:
                errors.append(exc)

        worker = threading.Thread(target=run, daemon=True)
        worker.start()
        try:
            yield samples
        finally:
            stop.set()
            worker.join()
        if errors:
            raise errors[0]
    finally:
        _ok(api.nvmlShutdown())
