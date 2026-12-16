"""Numerical checks of the custom Metal kernels on a real Apple GPU, no model download."""

import platform
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from tinyasr_cuda.acoustics import mel_filter

APPLE = platform.system() == "Darwin" and platform.machine() == "arm64"
if APPLE:
    import mlx.core as mx

    from tinyasr_cuda.apple import kernels
    from tinyasr_cuda.apple.decoder import Decoder, _cell, _join, _select
    from tinyasr_cuda.apple.encoder import bands
    from tinyasr_cuda.backend import initialize


@unittest.skipUnless(APPLE, "Requires Apple Silicon")
class AppleKernels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        initialize("metal-ane")

    def test_pcm16_reflection_and_sparse_mel(self):
        rng = np.random.default_rng(42)
        samples = rng.integers(-32768, 32768, (2, 4111), dtype=np.int16)
        lengths = np.array([2560, 4111], dtype=np.int32)
        win = np.hanning(400).astype(np.float32) ** 0.85
        frames = kernels.frames(mx.array(samples), mx.array(lengths), mx.array(win))
        norm = mx.array(samples.astype("f4") / 32768)
        other = kernels.frames(norm, mx.array(lengths), mx.array(win))
        np.testing.assert_array_equal(np.asarray(frames), np.asarray(other))
        for row, n in enumerate(lengths):
            x = samples[row, :n].astype("f4") / 32768
            padded = np.pad(x, (120, 400), mode="symmetric")
            count = (n + 80) // 160
            values = np.lib.stride_tricks.sliding_window_view(padded, 400)[::160][:count]
            centered = values - values.mean(axis=1, keepdims=True)
            prev = np.pad(centered, ((0, 0), (1, 0)), mode="edge")[:, :400]
            np.testing.assert_allclose(
                np.asarray(frames)[row, :count, :400], (centered - 0.97 * prev) * win, atol=2e-6
            )
        np.testing.assert_array_equal(np.asarray(frames)[:, :, 400:], 0)
        power = np.abs(np.fft.rfft(np.asarray(frames), axis=-1)[:, :, :256]) ** 2
        expected = np.log(np.maximum(power @ mel_filter(), 2**-23))
        np.testing.assert_allclose(
            np.asarray(kernels.logmel(frames, bands())), expected, atol=0.005, rtol=0.0002
        )

    def test_large_lstm_gate_and_joiner(self):
        gates = np.zeros((2, 2048), dtype="f2")
        gates[:, 1024:1536] = np.array([[48], [-48]], dtype="f2")
        zeros = mx.zeros((2, 512), dtype=mx.float16)
        ids = mx.array([1, 1], dtype=mx.int32)
        blank = mx.zeros_like(ids)
        h, c, _ = _cell(
            inputs=[
                mx.array(gates),
                mx.zeros((2, 2048), dtype=mx.float16),
                ids,
                blank,
                zeros,
                zeros,
                zeros,
                zeros,
            ],
            grid=(512, 2, 1),
            threadgroup=(128, 1, 1),
            output_shapes=[(2, 512)] * 3,
            output_dtypes=[mx.float16] * 3,
        )
        self.assertTrue(np.isfinite(np.asarray(h)).all())
        np.testing.assert_array_equal(np.asarray(c)[:, 0], [0.5, -0.5])
        z = _join(
            inputs=[c[:, None, :] * 96, blank, zeros],
            grid=(512, 2, 1),
            threadgroup=(128, 1, 1),
            output_shapes=[(2, 512)],
            output_dtypes=[mx.float16],
        )[0]
        np.testing.assert_array_equal(np.asarray(z)[:, 0], [1, -1])

    def test_blank_tie_zero_duration_and_exhausted_tracks(self):
        logits = np.zeros((4, 2088), dtype="f2")
        logits[1:, 3:5] = 8
        logits[0, 2080] = 20
        logits[0, 2082] = 9
        logits[:, 2085:] = 64
        raw = [
            mx.array(v, dtype=mx.int32)
            for v in ([0, 0, 0, 2], [0, 4, 0, 0], [2, 2, 2, 2], [9, 9, 9, 9])
        ]
        t, run, ids, prev = _select(
            inputs=[mx.array(logits), *raw],
            grid=(32, 4, 1),
            threadgroup=(32, 1, 1),
            output_shapes=[(4,)] * 4,
            output_dtypes=[mx.int32] * 4,
        )
        self.assertEqual(t.tolist(), [2, 1, 0, 2])
        self.assertEqual(run.tolist(), [0, 0, 1, 0])
        self.assertEqual(ids.tolist(), [0, 3, 3, 0])
        self.assertEqual(prev.tolist(), [9, 3, 3, 9])

    def test_numerical_failure_does_not_become_a_blank_transcript(self):
        decoder = SimpleNamespace(steps=1)
        decoder.block = lambda ep, lens, state: (
            state,
            mx.zeros((1, 1), dtype=mx.int32),
            mx.array(True),
        )
        for v in (float("inf"), float("nan")):
            with self.assertRaisesRegex(RuntimeError, "Non-finite"):
                Decoder.consume(decoder, mx.full((1, 1, 512), v), mx.array([1]), [None] * 3)
        decoder.block = lambda ep, lens, state: (
            state,
            mx.zeros((1, 1), dtype=mx.int32),
            mx.array(False),
        )
        with self.assertRaisesRegex(RuntimeError, "Incomplete"):
            Decoder.consume(decoder, mx.zeros((1, 1, 512)), mx.array([1]), [])

    def test_streaming_attention_masks_and_relative_offsets(self):
        rng = np.random.default_rng(31)

        def arr(shape):
            return rng.normal(0, 0.3, shape).astype("f2")

        for t, h in [(16, 4), (8, 4), (4, 4), (2, 8)]:
            s = 9 * t
            raw = arr((2, t, h * 68))
            keys = arr((2, s, h * 32))
            pos = arr((h, 4, t + s - 1))
            mask = np.arange(s)[None, :] < np.array([s - t, 0])[:, None]
            actual = kernels.online_attention(*map(mx.array, (raw, keys, pos, mask)))
            q = raw[:, :, : 32 * h].reshape(2, t, h, 32)
            scores = np.einsum(
                "bihd,bjhd->bhij", q.astype("f"), keys.reshape(2, s, h, 32).astype("f")
            )
            rel = np.einsum(
                "bihc,hcr->bhir",
                raw[:, :, 64 * h :].reshape(2, t, h, 4).astype("f"),
                pos.astype("f"),
            )
            offset = np.arange(s)[None, :] + t - 1 - np.arange(t)[:, None]
            shifted = np.take_along_axis(rel, offset[None, None, :, :], axis=-1)
            logits = (scores.astype("f2") + shifted.astype("f2")).astype("f")
            logits = np.where(mask[:, None, None, :], -np.inf, logits)
            exp = np.exp(logits - np.max(logits, axis=-1, keepdims=True))
            np.testing.assert_allclose(
                np.asarray(actual), exp / exp.sum(axis=-1, keepdims=True), atol=0.0006, rtol=0.002
            )

    def test_live_depthwise_context_and_edges(self):
        rng = np.random.default_rng(445)
        for k, t in [(31, 16), (31, 8), (15, 4), (15, 2)]:
            p = k // 2

            def values(*dims):
                return rng.normal(0, 0.3, dims).astype("f2")

            x = values(2, t + p, 64)
            wc, wm = values(p + 1, 64), values(k, 64)
            bc, bm, scale = values(64), values(64), values(2, k, 64)
            params = list(map(mx.array, [wc, wm, bc, bm, scale]))
            actual = np.asarray(kernels.online_dw(mx.array(x), params))
            local = np.pad(x[:, p:], [(0, 0), (p, p), (0, 0)])

            def ref(buf, weight, length):
                return np.stack(
                    [
                        (buf[:, i : i + len(weight)] * weight).sum(axis=1, dtype="f4")
                        for i in range(length)
                    ],
                    axis=1,
                ).astype("f2")

            a = ref(x, wc, t) + bc
            b = ref(local, wm, t) + bm
            y = (a + b * (1 + scale[0, :t] + scale[1, k - t :])).astype("f4")
            expected = np.logaddexp(y - 1, 0) - 0.08 * y - 0.3132617
            np.testing.assert_allclose(actual, expected, atol=0.002, rtol=0.002)

    def test_mlx_tanh_is_finite_for_extreme_projections(self):
        x = mx.array([-1024, -100, -48, 48, 100, 1024], dtype=mx.float16)
        np.testing.assert_array_equal(np.asarray(mx.tanh(x)), [-1, -1, -1, 1, 1, 1])

    def test_neural_engine_selection_requires_convolutions(self):
        from tinyasr_cuda.apple import ane

        op = SimpleNamespace(operator_name="ios18.conv")
        model = SimpleNamespace(get_compiled_model_path=lambda: "model")
        with patch.object(ane.ct.models.compute_plan.MLComputePlan, "load_from_path") as load:
            plan = load.return_value
            plan.model_structure.program.functions = {
                "main": SimpleNamespace(block=SimpleNamespace(operations=[op]))
            }
            plan.get_compute_device_usage_for_mlprogram_operation.return_value = None
            with self.assertRaisesRegex(RuntimeError, "Neural Engine"):
                ane.placement(model)
