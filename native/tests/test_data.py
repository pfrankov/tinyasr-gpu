import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tinyasr_cuda.config import Config
from tinyasr_cuda.corpus import prepare
from tinyasr_cuda.download import Artifact
from tinyasr_cuda.weights import prepare as model


class DataChecks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.item = Artifact("https://example.invalid/file", 4, hashlib.sha256(b"data").hexdigest())

    def test_existing_checkpoint_is_protected(self):
        dest = self.root / "file"
        dest.write_bytes(b"old")
        with self.assertRaises(ValueError):
            model(dest)
        self.assertEqual(dest.read_bytes(), b"old")

    def test_cache_integrity(self):
        dest = self.root / "item"
        with patch("urllib.request.urlopen", return_value=io.BytesIO(b"data")) as get:
            self.item.get(dest)
            self.item.get(dest)
            get.assert_called_once()
        dest.write_bytes(b"nope")
        with self.assertRaises(ValueError):
            self.item.get(dest)
        self.assertEqual(dest.read_bytes(), b"nope")

    def test_partial_never_published(self):
        for payload in [b"da", b"data!", b"nope"]:
            with (
                patch(
                    "urllib.request.urlopen",
                    side_effect=lambda *a, payload=payload, **kw: io.BytesIO(payload),
                ),
                patch("time.sleep"),
                self.assertRaises((ValueError, ConnectionError)),
            ):
                self.item.get(self.root / "item")
            self.assertEqual(list(self.root.iterdir()), [])

    def test_offline(self):
        with patch("urllib.request.urlopen") as get:
            with self.assertRaises(FileNotFoundError):
                prepare("fleurs-dev", self.root / "data", self.root / "raw", offline=True)
            get.assert_not_called()

    def test_limits(self):
        for kw in [
            {"decode": 0},
            {"decode": 96, "batch": 128},
            {"chunk": 41},
            {"seconds": 7},
            {"workers": 99},
            {"prefetch": 0},
        ]:
            with self.assertRaises(ValueError):
                Config(**kw)
