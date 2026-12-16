"""Resolve a native accelerator before importing either vendor's runtime."""

import os
import platform
import subprocess

from .config import Config

DEVICES = ("cuda", "metal", "metal-ane")
PROFILES = ("standard", "full-rate", "fast")


def default_device():
    return "metal" if platform.system() == "Darwin" and platform.machine() == "arm64" else "cuda"


def resolve_device(device, profile):
    if profile not in PROFILES:
        raise ValueError(f"Unknown profile {profile}")
    if profile == "standard":
        return device or default_device()
    if device not in (None, "metal-ane"):
        raise ValueError(f"The {profile} profile requires --device metal-ane")
    return "metal-ane"


def config_for(device, values):
    base = Config()
    profile = values.get("profile", "standard")
    device = resolve_device(device, profile)
    if device in ("metal", "metal-ane"):
        batch = 16 if profile == "fast" else 8
        decode = {"standard": 192, "full-rate": 384, "fast": 768}[profile]
        base = Config(batch=batch, seconds=batch * 16, decode=decode)
    settings = {k: v if values.get(k) is None else values[k] for k, v in vars(base).items()}
    if profile == "fast" and values.get("decode") is None:
        settings["decode"] = min(base.decode, settings["window"])
    return Config(**settings)


def initialize(device, fraction=None):
    if device not in DEVICES:
        raise ValueError(f"Unknown device {device}")
    if device == "cuda":
        if platform.system() != "Linux" or platform.machine() != "x86_64":
            raise RuntimeError(
                "CUDA requires Linux x86-64. Select --device metal on Apple Silicon."
            )
        os.environ.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("A working NVIDIA CUDA device is required")
        return
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise RuntimeError("Metal requires native arm64 Python on Apple Silicon")
    if tuple(int(x) for x in platform.mac_ver()[0].split(".")[:1]) < (15,):
        raise RuntimeError("This MLX / Core ML build requires macOS 15 or newer")
    if device == "metal-ane":
        os.environ.setdefault("TQDM_DISABLE", "1")
    import mlx.core as mx

    if not mx.metal.is_available():
        raise RuntimeError("A working Metal GPU is required")
    mx.set_default_device(mx.gpu)
    budget = int(memory_capacity(device) * (fraction or 0.32))
    mx.set_memory_limit(budget)
    mx.set_cache_limit(min(budget // 2, 2 * 2**30))


def memory_capacity(device):
    if device == "cuda":
        import torch

        return torch.cuda.get_device_properties(0).total_memory
    import mlx.core as mx

    return mx.device_info()["max_recommended_working_set_size"]


def engine_for(device, path, config, memory_fraction=None, *, profile="standard"):
    device = resolve_device(device, profile)
    if profile != "standard":
        from .apple.split import SplitEngine

        return SplitEngine(path, config, profile)
    if device == "cuda":
        import torch

        from .engine import Engine

        if memory_fraction is not None:
            torch.cuda.set_per_process_memory_fraction(memory_fraction)
        return Engine(path, config)
    from .apple.engine import Engine

    return Engine(path, config, device)


def stream_for(device, path, batch=1):
    if device == "cuda":
        from .streaming import Stream

        return Stream(path, batch)
    from .apple.streaming import Stream

    return Stream(path, batch, device)


def hardware(device, engine):
    if device != "cuda":
        import mlx.core as mx

        h = mx.device_info()
        result = {
            "device": device,
            "card": h["device_name"],
            "macos": platform.mac_ver()[0],
            "gpu_architecture": h["architecture"],
            "unified_memory_bytes": h["memory_size"],
            "recommended_working_set_bytes": h["max_recommended_working_set_size"],
            "mlx": mx.__version__,
        }
        if engine.ane is not None:
            import coremltools

            result.update(coremltools=coremltools.__version__, coreml=engine.ane.description())
        return result
    import torch
    import triton

    props = torch.cuda.get_device_properties(0)
    try:
        version = subprocess.run(
            ["nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"],
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
        driver = version.stdout.splitlines()[0]
    except (OSError, subprocess.SubprocessError, IndexError):
        driver = None
    return {
        "device": "cuda",
        "card": props.name,
        "vram_bytes": props.total_memory,
        "compute_capability": f"{props.major}.{props.minor}",
        "driver": driver,
        "torch": torch.__version__,
        "cuda": torch.version.cuda,
        "triton": triton.__version__,
    }
