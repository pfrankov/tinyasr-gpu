"""Small boundary checks. Integration checks use the selected accelerator."""

import itertools
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

from tinyasr_cuda.input_audio import SR, cut_ranges, inputs, load_pcm
from tinyasr_cuda.packets import WINDOW, BufferedStream
from tinyasr_cuda.weights import verify


class AudioChecks(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def test_stream_tail_does_not_extend_original_audio(self):
        class Probe(BufferedStream):
            batch = 1

            def step(self, pcm):
                self.frames += 1
                return pcm.shape

        stream = Probe()
        for samples in (2560, 7319, 7320, 51199, 51200, 51201):
            stream.reset_input()
            x = np.zeros((1, samples), dtype="f4")
            out = stream.push(x)
            self.assertEqual(len(out), max(0, (samples - 7320) // 5120 + 1))
            out += stream.finish()
            self.assertEqual(stream.samples, samples)
            feature_count = (samples + SR + 80) // 160
            self.assertEqual(len(out), 1 + (feature_count - 45) // 32)
            self.assertTrue(all(shape == (1, WINDOW) for shape in out))
            with self.assertRaises(ValueError):
                stream.finish()

    def test_bad_checkpoint(self):
        with self.assertRaises(ValueError):
            verify(b"TZF3")

    def test_duration_and_coverage(self):
        for chunk in (8, 14, 16, 20, 40):
            for size in (2560, chunk * SR, chunk * SR + 1, (2 * chunk + 1) * SR + 27):
                x = np.zeros(size, dtype="f4")
                parts = cut_ranges(x, chunk)
                self.assertEqual(parts[0][0], 0)
                self.assertEqual(parts[-1][-1], size)
                self.assertTrue(all(0 < b - a <= chunk * SR for a, b in parts))
                self.assertTrue(all(a[1] == b[0] for a, b in itertools.pairwise(parts)))

    def test_split_inside_quiet_gap(self):
        x = np.ones(21 * SR, dtype="f4")
        x[12 * SR : 13 * SR] = 0
        cut = cut_ranges(x, 16)[0][1]
        self.assertTrue(12 * SR < cut < 13 * SR)

    def test_clip_in_stereo_flac(self):
        for rate in (44100, 48000):
            x = np.sin(2 * np.pi * 440 * np.arange(rate * 2) / rate).astype("f4") * 0.3
            p = self.root / f"{rate}.flac"
            sf.write(p, np.stack([x, -x], axis=1), rate)
            span = next(inputs(p))
            a = load_pcm(span)
            self.assertEqual(len(a), 2 * SR)
            self.assertLess(float(np.max(abs(a))), 0.0002)

    def test_invalid_audio(self):
        p = self.root / "empty.wav"
        for data in (np.empty(0), np.zeros(1600), np.full(16000, np.nan)):
            sf.write(p, data, SR, subtype="FLOAT")
            with self.assertRaises(ValueError):
                load_pcm(next(inputs(p)))
        p.write_bytes(b"bad")
        with self.assertRaises(sf.LibsndfileError):
            list(inputs(p))

    def test_spans(self):
        import types

        frames = SR * 1801 + 170
        desc = types.SimpleNamespace(frames=frames, samplerate=SR, channels=1, format="WAV")
        with patch("soundfile.info", return_value=desc):
            f = self.root / "long.wav"
            f.touch()
            parts = list(inputs(f))
        self.assertEqual(len(parts), 3)
        self.assertEqual(sum(r.frames for r in parts), frames)
        self.assertEqual([r.last for r in parts], [False, False, True])
        self.assertTrue(all(a.start + a.frames == b.start for a, b in itertools.pairwise(parts)))


if __name__ == "__main__":
    unittest.main()
