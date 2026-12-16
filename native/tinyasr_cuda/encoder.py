"""Experimental batched offline implementation of the Russian TinyASR TZF3 Zipformer."""

import math

import numpy as np
import torch
import torch.nn.functional as F

from . import bias, feats, ops
from .acoustics import mel_filter
from .conv_cuda import depth
from .dwembed import dwembed
from .ops import depthwise, prepare, swoosh
from .point import pw
from .tzf import Reader


def rel_pos(length, d, device):
    v = torch.arange(-length + 1, length, device=device, dtype=torch.float32)
    a = (v.sign() * math.sqrt(d) * torch.log1p(v.abs() / math.sqrt(d)) * (2 * math.pi / d)).atan()
    p = a[:, None] * torch.arange(1, d // 2 + 1, device=device)
    y = torch.stack((p.cos(), p.sin()), dim=2).flatten(1)
    y[:, -1] = 1.0
    return y


def reduce_time(x, lengths, factor, weight):
    b, t, d = x.shape
    u = (t + factor - 1) // factor
    index = torch.arange(u * factor, device=x.device)[None, :]
    index = torch.minimum(index, lengths[:, None] - 1)
    xt = x.gather(1, index[..., None].expand(-1, -1, d)).view(b, u, factor, d)
    return (xt * weight[:, None]).sum(2)


class Encoder:
    def __init__(self, path, device="cuda", dtype=torch.float16):
        model = Reader(path)
        self.cfg, self.meta, self.pieces = model.cfg, model.meta, model.pieces
        self.device, self.dtype = device, dtype
        self.w = {
            k: torch.as_tensor(v, device=device, dtype=dtype) for k, v in model.arrays.items()
        }
        for k, x in self.w.items():
            if x.ndim == 4:
                self.w[k] = x.contiguous(memory_format=torch.channels_last)
            if k.endswith("log_scale"):
                self.w[k] = x.float().exp()
            if k.endswith(("downsample.bias", "downsample_output.bias")):
                self.w[k] = x.float().softmax(0).to(dtype)
        key = "encoder_embed.out.weight"
        self.w[key] = self.w[key].view(192, 128, 19).transpose(1, 2).reshape(192, -1).contiguous()
        self.conv_params = prepare(self.w)
        self.mel = torch.tensor(mel_filter(), device=device)
        self.window = torch.tensor(np.hanning(400) ** 0.85, device=device, dtype=torch.float32)
        assert self.cfg["n_stacks"] == 6 and self.cfg["context"] == 2

        self.pw = (
            self.w["encoder_embed.convnext.depthwise_conv.weight"].view(128, 49).T.contiguous()
        )
        self.fb = feats.prepare(self.mel)
        self.pointwise = [
            self.w[f"encoder_embed.convnext.pointwise_conv{i}.{k}"]
            for i in (1, 2)
            for k in ("weight", "bias")
        ]
        self.positions = {}
        # Relative biases depend on displacement alone, up to 40 s at 50 Hz.
        if type(self) is Encoder:
            pos = rel_pos(2048, self.cfg["pos_dim"], self.device).to(self.dtype)
            for key in self.w:
                if key.endswith("self_attn_weights.linear_pos.weight"):
                    name = key.removesuffix(".weight")
                    self.positions[name] = self.linear(pos, name).T.contiguous()

    def linear(self, x, key):
        return F.linear(x, self.w[key + ".weight"].flatten(1), self.w.get(key + ".bias"))

    def norm(self, x, key):
        return ops.norm(x, self.w[key + ".bias"], self.w[key + ".log_scale"])

    def feats(self, pcm, lengths):
        if pcm.dtype == torch.int16:
            pcm = torch.div(pcm, 32768.0)
        x = ops.frames(pcm, lengths, self.window)
        spec = torch.fft.rfft(x, n=512, dim=-1)
        return feats.sparse(spec, self.fb, 1)

    def front(self, x, lens):
        x = bias.front(self, x, lens).permute(0, 2, 3, 1)
        p = "encoder_embed.convnext."
        h = dwembed(x, self.pw, self.w[p + "depthwise_conv.bias"])
        x = pw(x, h, self.pointwise)
        x = self.linear(x.flatten(2), "encoder_embed.out")
        return self.norm(x, "encoder_embed.out_norm") + self.w["lang_embed.weight"][1]

    def weights(self, x, base, heads, lens):
        b, t, _ = x.shape
        p = base + "self_attn_weights."
        q, k, pq = self.linear(x, p + "in_proj").split([heads * 32, heads * 32, heads * 4], dim=-1)

        def split(y):
            return y.reshape(b, t, heads, -1).transpose(1, 2)

        pos = self.positions[p + "linear_pos"]
        scores = split(q) @ split(k).transpose(-1, -2)
        return ops.attention(scores, pq, pos, lens)

    def conv(self, x, p, lengths):
        y = F.glu(self.linear(x, p + "in_proj"), dim=-1)
        weights = self.conv_params[p + "depthwise_conv."]
        h = (
            depth(y, lengths, weights, 16, 64)
            if weights[1].size(0) == 31
            else depthwise(y, lengths, weights)
        )
        return x + self.linear(h, p + "out_proj")

    def layer(self, x, p, heads, lens):
        b, t, _ = x.shape
        orig = x
        a = self.weights(x, p, heads, lens)

        def attn(x, i):
            key = p + f"self_attn{i}."
            v = self.linear(x, key + "in_proj").view(b, t, heads, -1).transpose(1, 2)
            v = (a @ v).transpose(1, 2).reshape(b, t, -1)
            return x + self.linear(v, key + "out_proj")

        def ff(x, i):
            key = p + f"feed_forward{i}."
            y = swoosh(self.linear(x, key + "in_proj"), True)
            return x + self.linear(y, key + "out_proj")

        x = ff(x, 1)
        key = p + "nonlin_attention."
        u, v, w = self.linear(x, key + "in_proj").chunk(3, -1)
        x = x + self.linear((a[:, 0] @ (v * u.tanh())) * w, key + "out_proj")
        x = self.conv(attn(x, 1), p + "conv_module1.", lens)
        x = torch.lerp(orig, ff(x, 2), self.w[p + "bypass_mid.bypass_scale"])
        x = self.conv(attn(x, 2), p + "conv_module2.", lens)
        x = self.norm(ff(x, 3), p + "norm")
        return torch.lerp(orig, x, self.w[p + "bypass.bypass_scale"])

    def stack(self, x, lens, i):
        factor = self.cfg[f"downsampling_factor.{i}"]
        dim = self.cfg[f"encoder_dim.{i}"]
        x = F.pad(x, (0, dim - x.shape[2])) if dim > x.shape[2] else x[:, :, :dim]
        p = f"encoder.encoders.{i}."
        if factor > 1:
            orig = x
            x = reduce_time(x, lens, factor, self.w[p + "downsample.bias"])
        ls = (lens + factor - 1) // factor
        prefix = p + ("encoder." if factor > 1 else "")
        for j in range(self.cfg[f"num_encoder_layers.{i}"]):
            x = self.layer(x, prefix + f"layers.{j}.", self.cfg[f"num_heads.{i}"], ls)
        if factor > 1:
            up = x.repeat_interleave(factor, dim=1)[:, : orig.shape[1]]
            x = torch.lerp(orig, up, self.w[p + "out_combiner.bypass_scale"])
        return x

    def __call__(self, pcm, lengths):
        lens = ((lengths + 80) // 160 - 7) // 2
        feats = self.feats(pcm, lengths)
        x = self.front(feats, lens)
        keep = []
        for i in range(6):
            x = self.stack(x, lens, i)
            if i == 3:
                keep.append(x[:, :, 384:])
            if i == 4:
                keep.append(x[:, :, 256:])
        x = torch.cat([x, keep[1], keep[0]], dim=2)
        x = reduce_time(x, lens, 2, self.w["encoder.downsample_output.bias"])
        return x, (lens + 1) // 2
