"""Build a local Core ML artifact for each fixed shape and reuse verified files."""

import fcntl
import hashlib
import json
import platform
import shutil
import sys
import tempfile
from pathlib import Path

import coremltools as ct

from ..download import digest
from ..weights import CACHE, MODEL_SHA
from .ane import inspect_plan
from .central import program


def namespace():
    sources = [Path(__file__).with_name(k) for k in ("central.py", "encoder.py", "compiled.py")]
    parts = [MODEL_SHA, ct.__version__, platform.mac_ver()[0], platform.machine()]
    key = hashlib.sha256("-".join(parts + [digest(s) for s in sources]).encode()).hexdigest()[:20]
    return CACHE / "coreml" / key


def fingerprints(path):
    files = {}
    for entry in sorted(path.rglob("*")):
        if entry.is_symlink():
            raise ValueError(f"Unexpected symlink in {path}")
        if entry.is_file():
            files[entry.relative_to(path).as_posix()] = digest(entry)
    if not files:
        raise ValueError(f"Empty Core ML program at {path}")
    return files


def compile_into(source, batch, t, target):
    # This parent directory is specific to the source, weights and OS version.
    print(
        f"Compiling Core ML shape {batch} x {t} for the local cache…", file=sys.stderr, flush=True
    )
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / "artifact"
        path = stage / "encoder.mlmodelc"
        model = ct.convert(
            program(source, batch, t),
            source="milinternal",
            convert_to="mlprogram",
            minimum_deployment_target=ct.target.macOS15,
            compute_units=ct.ComputeUnit.CPU_AND_NE,
        )
        shutil.copytree(model.get_compiled_model_path(), path)
        checksums = fingerprints(path)
        (stage / "manifest.json").write_text(
            json.dumps(checksums, sort_keys=True), encoding="utf-8"
        )
        stage.rename(target)


def load(source, batch, t, root):
    root.mkdir(parents=True, exist_ok=True)
    target = root / f"batch-{batch}-frames-{t}"
    path = target / "encoder.mlmodelc"
    with (root / "compile.lock").open("a+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        hit = target.exists()
        if not hit:
            compile_into(source, batch, t, target)
        else:
            if target.is_symlink() or (target / "manifest.json").is_symlink():
                raise ValueError(f"Unexpected symlink in {target}")
            expected = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
            if not path.is_dir() or path.is_symlink() or expected != fingerprints(path):
                raise ValueError(f"Core ML artifact has changed. Remove {target} to rebuild it.")
        plan, conv = inspect_plan(str(path))
        compiled = ct.models.CompiledMLModel(str(path), compute_units=ct.ComputeUnit.CPU_AND_NE)
    return compiled, {
        "batch": batch,
        "time_rows": t,
        "preferred_operations": plan,
        "ne_preferred_convolutions": conv,
        "cache_hit": hit,
    }
