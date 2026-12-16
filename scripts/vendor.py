"""Prepare and verify the hardware-specific package from the supplied port."""
import argparse
import os
import platform
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "native"
VENV = SRC / ".venv"
PYTHON = VENV / "bin" / "python"
RUNNER = VENV / "bin" / "tinyasr-ru"
MODEL = ROOT / ".cache" / "en-ru-uk.tzf"
TARGETS = {
    "cuda": ("Linux", "x86_64", "requirements.lock", "cuda"),
    "metal": ("Darwin", "arm64", "requirements-macos.lock", "metal"),
    "coreml": ("Darwin", "arm64", "requirements-macos.lock", "metal-ane"),
}


def prepare(target: str) -> None:
    system, machine, lock, device = TARGETS[target]
    if (platform.system(), platform.machine()) != (system, machine):
        raise SystemExit(f"{target} requires {system} {machine}. Use make wheel for packaging only.")

    def run(*args):
        subprocess.run(args, cwd=ROOT, check=True, env={**os.environ, "VIRTUAL_ENV": str(VENV)})

    if not PYTHON.exists():
        run("uv", "venv", "--python", "3.12", VENV)
    run("uv", "pip", "install", "--python", PYTHON, "--only-binary", ":all:",
        "--require-hashes", "-r", SRC / lock)
    run("uv", "pip", "install", "--python", PYTHON, "--no-deps", "--no-build-isolation",
        "--reinstall", SRC)
    run(RUNNER, "fetch", "--model", MODEL)
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "example.txt"
        run(RUNNER, "transcribe", ROOT / "tests" / "fixtures" / "ru.wav", output, "--model", MODEL,
            "--device", device)
        actual = output.read_text(encoding="utf-8").strip()
        if actual != "Стоит уделить полчаса и прогуляться по необычной деревне.":
            raise SystemExit(f"Unexpected {target} transcript: {actual!r}")
        print(actual)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    prepare(parser.parse_args().target)
