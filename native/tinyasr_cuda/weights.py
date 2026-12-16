"""Install the original TZF3 checkpoint only on explicit request."""

import gzip
import hashlib
import json
import os
import tempfile
from pathlib import Path

from .download import Artifact

CATALOG = json.loads(Path(__file__).with_name("checkpoint.json").read_text(encoding="utf-8"))
REVISION = CATALOG["revision"]
SPEC = next(m for m in CATALOG["models"] if "ru" in m["languages"])
NAME = SPEC["name"]
CACHE = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "tinyasr-cuda-ru"
PATH = CACHE / NAME
URL = f"https://raw.githubusercontent.com/dkaraush/tinyasr/{REVISION}/models/{NAME}.gz"
GZIP_SHA = SPEC["gzipSha256"]
MODEL_SHA = SPEC["sha256"]
SIZE = SPEC["size"]


def verify(data: bytes) -> bytes:
    if len(data) != SIZE or hashlib.sha256(data).hexdigest() != MODEL_SHA:
        raise ValueError("Wrong en-ru-uk.tzf. Check the checkpoint revision.")
    return data


def prepare(path=PATH) -> None:
    path = Path(path)
    if path.exists():
        from .download import digest

        if path.stat().st_size != SIZE or digest(path) != MODEL_SHA:
            raise ValueError(f"Refusing to overwrite an unexpected checkpoint at {path}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    artifact = Artifact(URL, SPEC["gzipSize"], GZIP_SHA)
    with tempfile.TemporaryDirectory(dir=path.parent) as folder:
        gz = artifact.get(Path(folder) / (NAME + ".gz"))
        with gzip.open(gz, "rb") as stream:
            data = verify(stream.read(SIZE + 1))
        stage = Path(folder) / NAME
        stage.write_bytes(data)
        path.hardlink_to(stage)
