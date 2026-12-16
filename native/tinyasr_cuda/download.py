"""Pinned public files. A partial response is never installed or executed."""

import hashlib
import sys
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Artifact:
    url: str
    size: int
    sha256: str

    def verify(self, path: Path) -> None:
        if path.stat().st_size != self.size or digest(path) != self.sha256:
            raise ValueError(f"{path.name} differs from the pinned file")

    def get(self, path: Path) -> Path:
        if path.exists():
            self.verify(path)
            return path
        path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(3):
            try:
                self._transfer(path)
                return path
            except (TimeoutError, ConnectionError, urllib.error.URLError):
                if attempt == 2:
                    raise
                time.sleep(2**attempt)
        raise AssertionError("unreachable")

    def _transfer(self, path: Path) -> None:
        print(f"Downloading {path.name} ({self.size:,} bytes)", file=sys.stderr)
        with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
            with urllib.request.urlopen(self.url, timeout=90) as response:
                remaining = self.size
                while remaining:
                    data = response.read(min(1024 * 1024, remaining))
                    if not data:
                        raise ConnectionError(f"Truncated download of {path.name}")
                    remaining -= len(data)
                    tmp.write(data)
                if response.read(1):
                    raise ValueError(f"Oversize response for {path.name}")
            tmp.flush()
            self.verify(Path(tmp.name))
            path.hardlink_to(tmp.name)


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()
