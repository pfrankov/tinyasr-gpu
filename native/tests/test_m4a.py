"""Temporary media, filename retention and optional decoder errors."""

import io
import json
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import soundfile as sf

from tinyasr_cuda.config import Config
from tinyasr_cuda.files import decoded, transcribe


class Conversion(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.path = self.root / "радио и музыка.M4A"
        self.path.touch()

    def test_native_paths_need_no_ffmpeg(self):
        with patch("subprocess.run") as run:
            for path in (self.root, self.root / "one.wav", self.root / "one.flac"):
                with decoded(path) as (source, sec):
                    self.assertEqual(source, path)
                    self.assertEqual(sec, 0.0)
            run.assert_not_called()

    def test_cleanup_on_decode_failure(self):
        def fail(command, **kwargs):
            self.stage = Path(command[-1])
            self.stage.touch()
            raise subprocess.CalledProcessError(1, command)

        with (
            patch("subprocess.run", side_effect=fail),
            self.assertRaisesRegex(ValueError, "decode"),
            decoded(self.path),
        ):
            self.fail("Invalid media was accepted")
        self.assertFalse(self.stage.parent.exists())
        with (
            patch("subprocess.run", side_effect=FileNotFoundError),
            self.assertRaisesRegex(RuntimeError, "ffmpeg"),
            decoded(self.path),
        ):
            self.fail("Missing decoder was ignored")

    def test_transcribe_preserves_name(self):
        def audio(command, **kwargs):
            self.assertEqual(command[command.index("-i") + 1], str(self.path))
            self.stage = Path(command[-1])
            sf.write(self.stage, np.zeros(16000, dtype="f4"), 16000)

        args = SimpleNamespace(
            input=self.path,
            output=self.root / "result.jsonl",
            model=None,
            device="metal",
            profile="standard",
        )
        stdout = io.StringIO()
        with (
            patch("subprocess.run", side_effect=audio),
            patch("tinyasr_cuda.files.engine_for") as select,
            redirect_stdout(stdout),
        ):
            engine = select.return_value
            engine.config = Config()
            engine.recognize.return_value = ["слово"]
            engine.memory.return_value = {}
            transcribe(args, engine.config)
        self.assertFalse(self.stage.parent.exists())
        row = json.loads(args.output.read_text(encoding="utf-8"))
        self.assertEqual(
            (row["file"], row["duration_s"], row["text"]), (self.path.name, 1.0, "слово")
        )
        metrics = json.loads(stdout.getvalue())
        self.assertGreater(metrics["ffmpeg_s"], 0)
        self.assertGreaterEqual(
            metrics["total_s"], metrics["setup_s"] + metrics["ffmpeg_s"] + metrics["sec"]
        )
