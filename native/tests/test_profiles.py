"""Reference contracts and Metal / Core ML boundary tests."""

import json
import platform
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from reproduce import CASES, options, reference
from tinyasr_cuda.backend import config_for, initialize, resolve_device
from tinyasr_cuda.cli import parser

APPLE = platform.system() == "Darwin" and platform.machine() == "arm64"
if APPLE:
    import mlx.core as mx

    from tinyasr_cuda.apple import kernels, tiles
    from tinyasr_cuda.apple.split import SplitEngine, adaptive, coefficients, validity


class Profiles(unittest.TestCase):
    def test_device_selection(self):
        for profile in ("fast", "full-rate"):
            args = parser().parse_args(["bench", "one.wav", "out", "--profile", profile])
            self.assertEqual(resolve_device(args.device, profile), "metal-ane")
            cfg = config_for(args.device, vars(args))
            self.assertEqual(cfg.batch, 16 if profile == "fast" else 8)
            self.assertEqual(cfg.decode, 768 if profile == "fast" else 384)
            for device in ("metal", "cuda"):
                with self.assertRaisesRegex(ValueError, "metal-ane"):
                    resolve_device(device, profile)
        with self.assertRaises(ValueError):
            resolve_device(None, "other")

    def test_decode_respects_smaller_fast_windows_and_explicit_limits(self):
        for window, expected in ((256, 256), (384, 384), (768, 768), (1024, 768)):
            opts = {"profile": "fast", "window": window}
            self.assertEqual(config_for(None, opts).decode, expected)
        opts = {"profile": "fast", "window": 1024, "decode": 1024}
        self.assertEqual(config_for(None, opts).decode, 1024)
        with self.assertRaises(ValueError):
            config_for(None, {**opts, "window": 768})

    def test_decode_matches_each_recorded_profile(self):
        for mode, decode in (("fast", 768), ("full-rate", 384)):
            cfg = vars(config_for(None, {"profile": mode}))
            for name in CASES:
                ref = reference("metal-ane", name, mode)
                self.assertEqual(ref["config"], cfg)
                self.assertEqual(ref["config"]["decode"], decode)
                self.assertTrue(
                    all(r["sha256"] == ref["initial"]["sha256"] for r in ref["measured"])
                )

    def test_reference_has_complete_coverage_and_correct_profile(self):
        for mode in ("full-rate", "fast"):
            for name in CASES:
                ref = reference("metal-ane", name, mode)
                flags = options("metal-ane", name, mode)
                self.assertEqual(ref["profile"], mode)
                self.assertEqual(flags[flags.index("--profile") + 1], mode)
                self.assertEqual(ref["coreml"]["stage"], "zipformer_stacks_2_to_4")
                for row in [ref["initial"], *ref["measured"]]:
                    self.assertEqual(row["source_samples"], round(row["audio_s"] * 16000))
                    if mode == "full-rate":
                        self.assertEqual(row["valid_mel_frames"], row["full_rate_mel_frames"])
                    else:
                        self.assertLess(row["valid_mel_frames"], row["full_rate_mel_frames"])
                    if name in ("wav", "resident"):
                        self.assertEqual(row["empty_parts"], 0)
                        self.assertEqual(row["parts"], 2600)
                        self.assertEqual(row["files"], 193)
                        self.assertEqual(row["sha256"], ref["initial"]["sha256"])


@unittest.skipUnless(APPLE, "Requires Apple Silicon")
class NativeProfiles(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        initialize("metal-ane")

    def test_adaptive_geometry_is_per_source(self):
        lengths = np.array([2560, 2561, 83100, 159999, 160000, 160001, 256000], dtype="i4")
        counts, rows = adaptive(mx.array(lengths), int(lengths.max()))
        self.assertEqual(rows, 775)
        self.assertEqual(adaptive(mx.array(lengths[:5]), 160000)[1], 519)
        self.assertEqual(counts.tolist()[-4:], [519, 519, 775, 775])
        for length, count in zip(lengths.tolist(), counts.tolist(), strict=True):
            solo, _ = adaptive(mx.array([length]), length)
            self.assertEqual(solo.item(), count)
            self.assertEqual(count % 2, 1)
            centers = np.floor((np.arange(count) + 0.5) * length / count).astype(int)
            self.assertLess(centers[0], 200)
            self.assertLess(length - 1 - centers[-1], 199)
            self.assertLess(np.diff(centers).max(), 400)

    def test_adaptive_first_last_and_middle_frame(self):
        rng = np.random.default_rng(42)
        lengths = np.array([2560, 160000, 160001, 256000], dtype="i4")
        pcm = rng.integers(-32768, 32768, (4, 256000), dtype=np.int16)
        counts, rows = adaptive(mx.array(lengths), pcm.shape[1])
        win = np.hanning(400).astype("f4") ** 0.85
        x = kernels.frames(mx.array(pcm), mx.array(lengths), mx.array(win), counts, rows)
        output = np.asarray(x)
        for i, count in enumerate(counts.tolist()):
            raw = pcm[i, : lengths[i]].astype("f4") / 32768
            wave = np.pad(raw, (200, 200), mode="symmetric")
            for r in (0, count // 2, count - 1):
                center = int(np.float32(r + 0.5) * np.float32(lengths[i]) / np.float32(count))
                y = wave[center : center + 400]
                y = y - y.mean()
                expected = (y - 0.97 * np.r_[y[0], y[:-1]]) * win
                np.testing.assert_allclose(output[i, r, :400], expected, atol=2e-6)
        np.testing.assert_array_equal(output[:, :, 400:], 0)

    def test_partial_weighted_reductions_and_edge_masks(self):
        rng = np.random.default_rng(13)
        for f in (4, 8):
            w = np.arange(1, f + 1, dtype="f4")
            w /= w.sum()
            lengths = np.arange(1, 33, dtype="i4")
            x = rng.normal(size=(len(lengths), 32)).astype("f4")
            c = coefficients(w, lengths, 32)[:, 0, 0]
            actual = (x * c).reshape(len(x), -1, f).sum(axis=2)
            v = validity((lengths + f - 1) // f, 32 // f)
            for i, n in enumerate(lengths):
                stop = (n + f - 1) // f
                last = x[i, np.minimum(np.arange(stop * f), n - 1)]
                np.testing.assert_allclose(actual[i, :stop], last.reshape(-1, f) @ w, atol=0.001)
                self.assertEqual(int(v[i, 0, 0].sum()), stop)
                self.assertEqual(float(v[i, 1, 0, stop - 1]), 1.0)
                self.assertEqual(float(v[i, 1:, 0, stop:].sum()), 0.0)

    def test_projection_tails_and_activation(self):
        rng = np.random.default_rng(92)

        def arr(*shape):
            return mx.array(rng.uniform(-0.2, 0.2, shape).astype("f2"))

        weight = arr(96, 64)
        bias = arr(96)
        for n in (1, 7, 8, 15, 17, 31, 32, 33, 40, 64):
            data = arr(n, 64)
            skip = arr(n, 96)
            expected = mx.addmm(bias, data, weight.T)
            activated = tiles.project(data, weight, bias)
            resid = tiles.project(data, mx.contiguous(weight.T), bias, skip)
            np.testing.assert_allclose(
                np.asarray(activated), np.asarray(kernels.swoosh(expected, True)), atol=0.001
            )
            np.testing.assert_allclose(np.asarray(resid), np.asarray(expected + skip), atol=0.001)

    def test_tiled_convolutions_and_mask(self):
        rng = np.random.default_rng(12)

        def arr(*shape):
            return mx.array(rng.uniform(-0.15, 0.15, shape).astype("f2"))

        w = {}
        encoder = SimpleNamespace(w=w)
        for i, c, d in [(0, 1, 8), (4, 8, 32), (7, 32, 128)]:
            w[f"encoder_embed.conv.{i}.weight"] = arr(d, 3, 3, c)
            w[f"encoder_embed.conv.{i}.bias"] = arr(d)
        encoder.subsample_w = tiles.projections(encoder)
        inputs = arr(2, 41, 80)
        lengths = mx.array([9, 17])
        x = inputs[:, :, :, None]
        for i, stride, pad in [(0, 1, (0, 1)), (4, 2, 0), (7, (1, 2), 0)]:
            k = f"encoder_embed.conv.{i}"
            z = mx.conv2d(x, w[k + ".weight"], stride=stride, padding=pad)
            y = kernels.swoosh(z + w[k + ".bias"], False)
            if i == 7:
                y = mx.where((mx.arange(17)[None, :] < lengths[:, None])[:, :, None, None], y, 0.0)
            actual = tiles.zero(encoder, inputs) if i == 0 else tiles.apply(encoder, i, x, lengths)
            np.testing.assert_allclose(np.asarray(actual), np.asarray(y), atol=0.002)
            x = y
        weight = arr(128, 7, 7, 1)
        bias = arr(128)
        expected = mx.conv2d(x, weight, padding=3, groups=128) + bias
        actual = tiles.dw(x, mx.contiguous(weight.reshape(128, 49).T), bias)
        np.testing.assert_allclose(np.asarray(actual), np.asarray(expected), atol=0.002)

    def test_bad_cache_prevents_load(self):
        from tinyasr_cuda.apple import compiled

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "batch-8-frames-256"
            p = target / "encoder.mlmodelc"
            p.mkdir(parents=True)
            blob = p / "model.mil"
            blob.write_bytes(b"abc")
            (target / "manifest.json").write_text(json.dumps(compiled.fingerprints(p)))
            blob.write_bytes(b"123")
            with (
                patch.object(compiled, "inspect_plan") as plan,
                self.assertRaisesRegex(ValueError, "changed"),
            ):
                compiled.load(None, 8, 256, root)
            plan.assert_not_called()

    def test_oversize_clip_setting_fails_before_load(self):
        with self.assertRaisesRegex(ValueError, "chunk"):
            SplitEngine(None, SimpleNamespace(chunk=17), "fast")
