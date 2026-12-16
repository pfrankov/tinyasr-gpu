"""Russian Zipformer on Metal. Activations use [batch, time, channels]."""

import math
from functools import partial

import mlx.core as mx
import numpy as np

from ..acoustics import mel_filter
from ..tzf import Reader
from . import kernels


def position_table(length, d):
    v = np.arange(1 - length, length, dtype="f4")
    a = np.arctan(
        np.sign(v) * math.sqrt(d) * np.log1p(np.abs(v) / math.sqrt(d)) * (2 * math.pi / d)
    )
    p = a[:, None] * np.arange(1, d // 2 + 1, dtype="f4")
    y = np.stack([np.cos(p), np.sin(p)], axis=-1).reshape(len(v), d)
    y[:, -1] = 1.0
    return y


def rel_pos(length, d):
    return mx.array(position_table(length, d), dtype=mx.float16)


def reduce_time(x, lens, factor, weights):
    b, t, d = x.shape
    u = (t + factor - 1) // factor
    index = mx.minimum(mx.arange(u * factor)[None, :], lens[:, None] - 1)
    values = mx.take_along_axis(x, index[:, :, None], axis=1).reshape(b, u, factor, d)
    return mx.sum((values * weights[:, None]).astype(mx.float32), axis=2).astype(mx.float16)


@partial(mx.compile, shapeless=True)
def glu(x, y):
    return x * mx.sigmoid(y)


@partial(mx.compile, shapeless=True)
def lerp(x, y, w):
    return (x.astype(mx.float32) + (y.astype(mx.float32) - x.astype(mx.float32)) * w).astype(
        mx.float16
    )


def bands():
    mel = mel_filter()
    if np.max(np.count_nonzero(mel, axis=0)) > 16:
        raise ValueError("This kernel requires at most 16 FFT bins per filter")
    first = np.argmax(mel > 0, axis=0).astype("i4")
    bins = np.minimum(first[None, :] + np.arange(16)[:, None], 255)
    return mx.array(first), mx.array(mel[bins, np.arange(80)[None, :]])


class Encoder:
    def __init__(self, path, online=False, hybrid=False):
        if not mx.metal.is_available() or mx.default_device() != mx.gpu:
            raise RuntimeError("The Metal backend requires MLX on an Apple Silicon GPU")
        source = path if isinstance(path, Reader) else Reader(path)
        self.cfg, self.meta, self.pieces = source.cfg, source.meta, source.pieces
        # Both runtimes consume the same verified checkpoint. Keep the convolution
        # filters in their original layout for Core ML, never re-read the weights.
        self.embedding = {}
        if hybrid:
            for k in list(source.arrays):
                if k.startswith(("encoder_embed.conv", "encoder_embed.out.")):
                    self.embedding[k] = source.arrays.pop(k).astype("f2")
        self.w = {k: mx.array(a, dtype=mx.float16) for k, a in source.arrays.items()}
        self.window = mx.array(np.hanning(400) ** 0.85, dtype=mx.float32)
        self.mel = bands()
        self.conv_params = {}
        self.positions = {}
        self._prepare_weights(online)
        if not hybrid:
            key = "encoder_embed.out.weight"
            self.w[key] = mx.contiguous(
                self.w[key].reshape(192, 128, 19).transpose(0, 2, 1).reshape(192, -1)
            )
        mx.eval(self.w, self.conv_params, self.positions, self.window, self.mel)

    def _prepare_weights(self, online):
        pe = None if online else rel_pos(2048, self.cfg["pos_dim"])
        for key, x in self.w.items():
            if x.ndim == 4:
                self.w[key] = mx.contiguous(x.transpose(0, 2, 3, 1))
            if key.endswith("log_scale"):
                self.w[key] = mx.exp(x.astype(mx.float32))
            if key.endswith(("downsample.bias", "downsample_output.bias")):
                self.w[key] = mx.softmax(x.astype(mx.float32)).astype(mx.float16)
            if key.endswith(".depthwise_conv.chunkwise_conv_scale"):
                self._conv_params(key.removesuffix("chunkwise_conv_scale"), x)
            if not online and key.endswith("self_attn_weights.linear_pos.weight"):
                v = self.linear(pe, key.removesuffix(".weight"))
                self.positions[key] = mx.contiguous(
                    v.reshape(-1, x.shape[0] // 4, 4).transpose(1, 0, 2)
                )

    def _conv_params(self, key, scale):
        w = self.w
        self.conv_params[key] = (
            mx.contiguous(w[key + "causal_conv.weight"][:, 0].T),
            mx.contiguous(w[key + "chunkwise_conv.weight"][:, 0].T),
            w[key + "causal_conv.bias"],
            w[key + "chunkwise_conv.bias"],
            mx.contiguous(scale.transpose(0, 2, 1)),
        )

    def linear(self, x, key):
        matrix = self.w[key + ".weight"]
        w = matrix.reshape(matrix.shape[0], -1).T
        bias = self.w.get(key + ".bias")
        if bias is None:
            return x @ w
        return mx.addmm(bias, x, w)

    def norm(self, x, key):
        return kernels.norm(x, self.w[key + ".bias"], self.w[key + ".log_scale"])

    def logmel(self, frames):
        return kernels.logmel(frames, self.mel)

    def feats(self, pcm, lengths):
        return self.logmel(kernels.frames(pcm, lengths, self.window))

    def subsample(self, x):
        x = x[:, :, :, None]
        for i, stride, pad in [(0, 1, (0, 1)), (4, 2, 0), (7, (1, 2), 0)]:
            p = f"encoder_embed.conv.{i}"
            x = mx.conv2d(x, self.w[p + ".weight"], stride=stride, padding=pad)
            x = kernels.swoosh(x + self.w[p + ".bias"], False)
        return x

    def front(self, x, lens):
        z = self.subsample(x)
        valid = mx.arange(z.shape[1])[None, :] < lens[:, None]
        z = mx.where(valid[:, :, None, None], z, 0)
        p = "encoder_embed.convnext."
        y = mx.conv2d(z, self.w[p + "depthwise_conv.weight"], padding=3, groups=128)
        h = kernels.swoosh(
            self.linear(y + self.w[p + "depthwise_conv.bias"], p + "pointwise_conv1"), True
        )
        x = z + self.linear(h, p + "pointwise_conv2")
        return self.linear(x.flatten(2), "encoder_embed.out")

    def weights(self, x, base, heads, lens):
        b, t, _ = x.shape
        p = base + "self_attn_weights."
        q, k, pq = mx.split(self.linear(x, p + "in_proj"), [32 * heads, 64 * heads], axis=-1)
        q = q.reshape(b, t, heads, 32).transpose(0, 2, 1, 3)
        k = k.reshape(b, t, heads, 32).transpose(0, 2, 3, 1)
        pos = self.positions[p + "linear_pos.weight"]
        return kernels.attention(q @ k, pq, pos, lens)

    def conv(self, x, p, lens):
        u, v = mx.split(self.linear(x, p + "in_proj"), 2, axis=-1)
        h = kernels.depthwise(glu(u, v), lens, self.conv_params[p + "depthwise_conv."])
        return x + self.linear(h, p + "out_proj")

    def ff(self, x, p, i):
        key = p + f"feed_forward{i}."
        y = kernels.swoosh(self.linear(x, key + "in_proj"), True)
        return x + self.linear(y, key + "out_proj")

    def context(self, key, x, attention):
        return x

    def layer(self, x, p, heads, lens):
        b, t, _ = x.shape
        orig = x
        a = self.weights(x, p, heads, lens)

        def attn(x, i):
            key = p + f"self_attn{i}."
            v = self.context(key, self.linear(x, key + "in_proj"), a)
            v = v.reshape(b, v.shape[1], heads, -1).transpose(0, 2, 1, 3)
            z = (a @ v).transpose(0, 2, 1, 3).reshape(b, t, -1)
            return x + self.linear(z, key + "out_proj")

        x = self.ff(x, p, 1)
        key = p + "nonlin_attention."
        u, v, w = mx.split(self.linear(x, key + "in_proj"), 3, axis=-1)
        nl = self.context(key, v * mx.tanh(u), a)
        x = x + self.linear((a[:, 0] @ nl) * w, key + "out_proj")
        x = self.conv(attn(x, 1), p + "conv_module1.", lens)
        x = lerp(orig, self.ff(x, p, 2), self.w[p + "bypass_mid.bypass_scale"])
        x = self.conv(attn(x, 2), p + "conv_module2.", lens)
        x = self.norm(self.ff(x, p, 3), p + "norm")
        return lerp(orig, x, self.w[p + "bypass.bypass_scale"])

    def stack(self, x, lens, i):
        f = self.cfg[f"downsampling_factor.{i}"]
        d = self.cfg[f"encoder_dim.{i}"]
        x = mx.pad(x, [(0, 0), (0, 0), (0, d - x.shape[2])]) if d > x.shape[2] else x[:, :, :d]
        p = f"encoder.encoders.{i}."
        if f > 1:
            orig = x
            x = reduce_time(x, lens, f, self.w[p + "downsample.bias"])
        ls = (lens + f - 1) // f
        root = p + ("encoder." if f > 1 else "")
        for j in range(self.cfg[f"num_encoder_layers.{i}"]):
            x = self.layer(x, root + f"layers.{j}.", self.cfg[f"num_heads.{i}"], ls)
        if f > 1:
            up = mx.repeat(x, f, axis=1)[:, : orig.shape[1]]
            x = lerp(orig, up, self.w[p + "out_combiner.bypass_scale"])
        return x

    def encode(self, x, lens):
        x = self.norm(x, "encoder_embed.out_norm") + self.w["lang_embed.weight"][1]
        keep = []
        for i in range(6):
            x = self.stack(x, lens, i)
            if i == 3:
                keep.append(x[:, :, 384:])
            if i == 4:
                keep.append(x[:, :, 256:])
        x = mx.concatenate([x, keep[1], keep[0]], axis=2)
        x = reduce_time(x, lens, 2, self.w["encoder.downsample_output.bias"])
        return self.linear(x, "joiner.encoder_proj"), (lens + 1) // 2

    def __call__(self, pcm, lengths):
        lens = ((lengths + 80) // 160 - 7) // 2
        y = self.front(self.feats(pcm, lengths), lens)
        return self.encode(y, lens)
