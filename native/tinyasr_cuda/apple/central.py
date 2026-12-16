"""The middle nine Zipformer layers as one static Core ML program.

Sequence is the contiguous dimension (batch, channel, 1, time). Blocks keep
the full context. All three weighted reductions replicate the last valid row.
"""

import coremltools as ct
import numpy as np
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.mil import types

from .encoder import position_table


def add(x, y):
    return mb.add(x=x, y=y)


def mul(x, y):
    return mb.mul(x=x, y=y)


def split(x, n):
    return mb.split(x=x, num_splits=n, axis=1)


def reshape(x, *shape):
    return mb.reshape(x=x, shape=list(shape))


def crop(x, axis, start, length):
    shape = list(x.shape)
    shape[axis] = length
    begin = [0] * 4
    begin[axis] = start
    return mb.slice_by_size(x=x, begin=begin, size=shape)


def dot(x, y):
    return mb.einsum(values=(x, y), equation="nchw,nwhu->nchu")


def channels(x, c):
    if x.shape[1] == c:
        return x
    if x.shape[1] > c:
        return crop(x, 1, 0, c)
    return mb.pad(
        x=x, pad=[0, 0, 0, c - x.shape[1], 0, 0, 0, 0], mode="constant", constant_val=np.float16(0)
    )


def swoosh(x, left=False):
    """The two linear tails plus softplus(-abs(u)) avoid large arguments on ANE."""
    f = np.float16
    shift = f(4 if left else 1)
    bias = f(0.035 if left else 0.3132617)
    u = mb.sub(x=x, y=shift)
    soft = mb.softplus(x=mul(mb.abs(x=u), f(-1)))
    tails = mb.leaky_relu(x=u, alpha=f(-0.08 / 0.92))
    return add(soft, mb.linear_activation(x=tails, alpha=f(0.92), beta=f(-bias - 0.08 * shift)))


class Stack:
    def __init__(self, source, i):
        self.root = f"encoder.encoders.{i}."
        self.d = source.cfg[f"encoder_dim.{i}"]
        self.heads = source.cfg[f"num_heads.{i}"]
        self.factor = source.cfg[f"downsampling_factor.{i}"]
        self.w = {k: v.astype("f2") for k, v in source.arrays.items() if k.startswith(self.root)}

    def linear(self, x, key):
        matrix = self.w[key + ".weight"]
        return mb.conv(x=x, weight=matrix[:, :, None, None], bias=self.w[key + ".bias"])

    def combine(self, original, x, p):
        scale = self.w[p + "bypass_scale"].reshape(1, -1, 1, 1)
        return add(original, mul(mb.sub(x=x, y=original), scale))

    def normalize(self, x, p):
        y = mb.sub(x=x, y=self.w[p + ".bias"].reshape(1, -1, 1, 1))
        rms = mb.reduce_mean(x=mul(y, y), axes=[1], keep_dims=True)
        scale = np.float16(np.exp(self.w[p + ".log_scale"].astype("f4")))
        return mul(x, mul(mb.rsqrt(x=rms, epsilon=np.float16(0)), scale))

    def ff(self, x, p, index):
        key = p + f"feed_forward{index}."
        h = swoosh(self.linear(x, key + "in_proj"), True)
        return add(x, self.linear(h, key + "out_proj"))

    def conv(self, x, p):
        a, b = split(self.linear(x, p + "in_proj"), 2)
        v = mul(mul(a, mb.sigmoid(x=b)), self.valid)
        key = p + "depthwise_conv."
        scale = self.w[key + "chunkwise_conv_scale"]
        k = scale.shape[-1]
        radius = k // 2

        def depth(name, right):
            prefix = key + name
            wt = self.w[prefix + ".weight"]
            return mb.conv(
                x=v,
                weight=wt[:, :, None, :],
                bias=self.w[prefix + ".bias"],
                pad_type="custom",
                pad=[0, 0, radius, right],
                groups=self.d,
            )

        causal = depth("causal_conv", 0)
        local = depth("chunkwise_conv", radius)
        edge = np.ones((1, self.d, 1, x.shape[-1]), dtype="f2")
        edge[0, :, 0, :k] += scale[0]
        # One hot distance to the true right edge selects the learned scale.
        multiplier = add(edge, mb.conv(x=self.right, weight=scale[1, :, ::-1, None, None].copy()))
        y = swoosh(add(causal, mul(multiplier, local)))
        return add(x, self.linear(y, p + "out_proj"))

    def regroup(self, x):
        b, d, _, t = x.shape
        return mb.transpose(x=reshape(x, b, self.heads, d // self.heads, t), perm=[0, 2, 1, 3])

    def attention(self, x, p):
        t = x.shape[-1]
        q, k, u = mb.split(
            x=self.linear(x, p + "in_proj"),
            axis=1,
            split_sizes=[32 * self.heads, 32 * self.heads, 4 * self.heads],
        )
        keys = mb.transpose(x=self.regroup(k), perm=[0, 3, 2, 1])
        logits = dot(keys, self.regroup(q))
        # Fold the fixed displacement table into four broadcast products.
        pos = position_table(t, 48).astype("f2") @ self.w[p + "linear_pos.weight"].T
        indices = np.arange(t)[:, None] - np.arange(t)[None, :] + t - 1
        table = pos[indices].reshape(t, t, self.heads, 4).transpose(0, 2, 1, 3)
        terms = [
            mul(z, np.ascontiguousarray(table[None, :, :, :, i]))
            for i, z in enumerate(split(self.regroup(u), 4))
        ]
        bias = add(add(terms[0], terms[1]), add(terms[2], terms[3]))
        scores = add(add(logits, bias), self.mask)
        return mb.softmax(x=scores, axis=1)

    def attend(self, x, key, attention):
        v = self.regroup(self.linear(x, key + "in_proj"))
        z = mb.transpose(x=dot(v, attention), perm=[0, 2, 1, 3])
        y = reshape(z, x.shape[0], 12 * self.heads, 1, x.shape[-1])
        return add(x, self.linear(y, key + "out_proj"))

    def layer(self, x, p):
        original = x
        attention = self.attention(x, p + "self_attn_weights.")
        x = self.ff(x, p, 1)
        key = p + "nonlin_attention."
        u, v, w = split(self.linear(x, key + "in_proj"), 3)
        y = dot(mul(v, mb.tanh(x=u)), crop(attention, 2, 0, 1))
        x = add(x, self.linear(mul(y, w), key + "out_proj"))
        x = self.conv(self.attend(x, p + "self_attn1.", attention), p + "conv_module1.")
        x = self.combine(original, self.ff(x, p, 2), p + "bypass_mid.")
        x = self.conv(self.attend(x, p + "self_attn2.", attention), p + "conv_module2.")
        x = self.normalize(self.ff(x, p, 3), p + "norm")
        return self.combine(original, x, p + "bypass.")

    def __call__(self, x, valid, coeff):
        self.valid, self.right = mb.split(x=valid, axis=1, split_sizes=[1, 15])
        invalid = mb.sub(x=np.float16(1), y=mb.transpose(x=self.valid, perm=[0, 3, 2, 1]))
        self.mask = mul(invalid, np.float16(-1e4))
        f = self.factor
        # Coefficients already contain the tail correction for partial groups.
        reduced = mb.avg_pool(
            x=mul(x, mul(coeff, np.float16(f))),
            kernel_sizes=[1, f],
            strides=[1, f],
            pad_type="valid",
        )
        y = channels(reduced, self.d)
        for j in range(3):
            y = self.layer(y, self.root + f"encoder.layers.{j}.")
        up = mb.upsample_nearest_neighbor(x=y, scale_factor_height=1, scale_factor_width=f)
        return self.combine(channels(x, self.d), up, self.root + "out_combiner.")


def program(source, batch, t):
    def spec(c, steps):
        return mb.TensorSpec(shape=(batch, c, 1, steps), dtype=types.fp16)

    a, b, c = (Stack(source, i) for i in [2, 3, 4])

    @mb.program(
        input_specs=[spec(256, t), spec(16, t // 4), spec(16, t // 8), spec(3, t)],
        opset_version=ct.target.macOS15,
    )
    def graph(x, valid4, valid8, coeff):
        w2, w3, w4 = split(coeff, 3)
        x2 = a(x, valid4, w2)
        x3 = b(x2, valid8, w3)
        x4 = c(channels(x3, 384), valid4, w4)
        return mb.concat(values=[x4, crop(x3, 1, 384, 128)], axis=1, name="states")

    return graph
