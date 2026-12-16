"""Incremental Zipformer pass for the same Russian TZF3 weights, with left context."""

import torch
import torch.nn.functional as F

from .encoder import Encoder, rel_pos
from .ops import swoosh


class OnlineEncoder(Encoder):
    def __init__(self, path, batch):
        super().__init__(path)
        self.batch = batch
        self.step = self.cfg["chunk"]
        self.left = self.cfg["left_context"]
        if (self.step, self.left) != (16, 128):
            raise ValueError("This implementation targets chunk=16, left_context=128.")
        self.history = {}
        self.processed = torch.zeros(batch, dtype=torch.int64, device=self.device)
        self.emb_cache = torch.zeros(batch, 3, 19, 128, dtype=self.dtype, device=self.device)
        self.present = {}
        self.prepare_positions()

    def prepare_positions(self):
        for i in range(6):
            ds = self.cfg[f"downsampling_factor.{i}"]
            t, left = self.step // ds, self.left // ds
            heads = self.cfg[f"num_heads.{i}"]
            root = f"encoder.encoders.{i}." + ("encoder." if ds > 1 else "")
            pos = rel_pos(t + left, self.cfg["pos_dim"], self.device)[: left + 2 * t - 1].to(
                self.dtype
            )
            for j in range(self.cfg[f"num_encoder_layers.{i}"]):
                p = root + f"layers.{j}."
                pe = self.linear(pos, p + "self_attn_weights.linear_pos")
                self.present[p] = pe.view(-1, heads, 4).permute(1, 2, 0).contiguous()

    def clear(self):
        self.emb_cache.zero_()
        self.processed.zero_()
        for value in self.history.values():
            value.zero_()

    def remember(self, key, x, keep):
        if key not in self.history:
            self.history[key] = x.new_zeros((self.batch, keep, x.shape[2]))
        state = self.history[key]
        buf = torch.cat((state, x), dim=1)
        state.copy_(buf[:, -keep:])
        return buf

    def front_online(self, pcm):
        # The caller provides 120 samples before and after the 45 feature frames.
        x = pcm.unfold(1, 400, 160)
        x = x - x.mean(-1, keepdim=True)
        a = F.pad(x, (1, 0), mode="replicate")
        spec = torch.fft.rfft((x - 0.97 * a[:, :, :-1]) * self.window, n=512, dim=-1)
        power = spec.real.square() + spec.imag.square()
        x = (power[..., :256] @ self.mel).clamp_min_(2**-23).log_().to(self.dtype).unsqueeze(1)
        for i, s, pad in [(0, 1, (0, 1)), (4, 2, 0), (7, (1, 2), 0)]:
            p = f"encoder_embed.conv.{i}"
            x = F.conv2d(x, self.w[p + ".weight"], self.w[p + ".bias"], stride=s, padding=pad)
            x = swoosh(x, False)
        p = "encoder_embed.convnext."
        rows = torch.cat([self.emb_cache, x.permute(0, 2, 3, 1)], dim=1)
        self.emb_cache.copy_(rows[:, self.step : self.step + 3])
        y = F.conv2d(
            rows.permute(0, 3, 1, 2),
            self.w[p + "depthwise_conv.weight"],
            self.w[p + "depthwise_conv.bias"],
            groups=128,
            padding=(0, 3),
        )
        y = swoosh(self.linear(y.permute(0, 2, 3, 1), p + "pointwise_conv1"), True)
        y = rows[:, 3:-3] + self.linear(y, p + "pointwise_conv2")
        y = self.linear(y.flatten(2), "encoder_embed.out")
        return self.norm(y, "encoder_embed.out_norm") + self.w["lang_embed.weight"][1]

    def weights_online(self, x, p, h, left, mask):
        b, t, _ = x.shape

        def split(y):
            return y.reshape(b, y.size(1), h, -1).transpose(1, 2)

        q, k, pq = self.linear(x, p + "self_attn_weights.in_proj").split(
            [h * 32, h * 32, h * 4], dim=-1
        )
        k = self.remember(p + "key", k, left)
        scores = split(q) @ split(k).transpose(-1, -2)
        rel = split(pq) @ self.present[p]
        strides = rel.stride()
        r = rel.as_strided((b, h, t, left + t), (*strides[:2], strides[2] - 1, 1), t - 1)
        return scores.add_(r).masked_fill_(mask[:, None, None, :], float("-inf")).softmax(-1)

    def conv_online(self, x, p):
        t = x.size(1)
        y = F.glu(self.linear(x, p + "in_proj"), dim=-1)
        cw, m, b1, b2, scale = self.conv_params[p + "depthwise_conv."]
        k = m.size(0)
        lp = k // 2
        buf = self.remember(p + "causal", y, lp)
        ca = (buf.unfold(1, lp + 1, 1) * cw.T).sum(-1) + b1
        local = F.pad(y, (0, 0, lp, lp)).unfold(1, k, 1)
        ch = (local * m.T).sum(-1) + b2
        if t < k:
            edges = 1 + scale[0, :t] + scale[1, k - t :]
        else:
            edges = 1 + F.pad(scale[0], (0, 0, 0, t - k)) + F.pad(scale[1], (0, 0, t - k, 0))
        v = swoosh((ca + ch * edges).contiguous(), False)
        return x + self.linear(v, p + "out_proj")

    def online_layer(self, x, p, h, left, mask):
        b, t, _ = x.shape
        orig = x
        a = self.weights_online(x, p, h, left, mask)

        def ff(v, i):
            key = p + f"feed_forward{i}."
            return v + self.linear(swoosh(self.linear(v, key + "in_proj"), True), key + "out_proj")

        def attn(v, i):
            key = p + f"self_attn{i}."
            prev = self.remember(key, self.linear(v, key + "in_proj"), left)
            context = prev.view(b, t + left, h, -1).transpose(1, 2)
            y = (a @ context).transpose(1, 2).reshape(b, t, -1)
            return v + self.linear(y, key + "out_proj")

        x = ff(x, 1)
        key = p + "nonlin_attention."
        u, v, w = self.linear(x, key + "in_proj").chunk(3, -1)
        nl = self.remember(key, v * u.tanh(), left)
        x = x + self.linear((a[:, 0] @ nl) * w, key + "out_proj")
        x = self.conv_online(attn(x, 1), p + "conv_module1.")
        x = torch.lerp(orig, ff(x, 2), self.w[p + "bypass_mid.bypass_scale"])
        x = self.conv_online(attn(x, 2), p + "conv_module2.")
        return torch.lerp(orig, self.norm(ff(x, 3), p + "norm"), self.w[p + "bypass.bypass_scale"])

    def online_stack(self, x, i):
        factor = self.cfg[f"downsampling_factor.{i}"]
        dim = self.cfg[f"encoder_dim.{i}"]
        x = F.pad(x, (0, dim - x.size(2))) if dim > x.size(2) else x[:, :, :dim]
        p = f"encoder.encoders.{i}."
        if factor > 1:
            orig = x
            x = (
                x.reshape(self.batch, -1, factor, dim) * self.w[p + "downsample.bias"][:, None]
            ).sum(2)
        left = self.left // factor
        cols = torch.arange(x.size(1) + left, device=self.device)
        mask = cols[None, :] * factor + self.processed[:, None] < self.left
        prefix = p + ("encoder." if factor > 1 else "")
        for j in range(self.cfg[f"num_encoder_layers.{i}"]):
            x = self.online_layer(
                x, prefix + f"layers.{j}.", self.cfg[f"num_heads.{i}"], left, mask
            )
        if factor > 1:
            x = torch.lerp(
                orig, x.repeat_interleave(factor, dim=1), self.w[p + "out_combiner.bypass_scale"]
            )
        return x

    def push(self, pcm):
        x = self.front_online(pcm)
        keep = []
        for i in range(6):
            x = self.online_stack(x, i)
            if i == 3:
                keep.append(x[:, :, 384:])
            if i == 4:
                keep.append(x[:, :, 256:])
        x = torch.cat([x, keep[1], keep[0]], dim=2).reshape(self.batch, 8, 2, 512)
        x = (x * self.w["encoder.downsample_output.bias"][:, None]).sum(2)
        self.processed.add_(self.step).clamp_max_(self.left)
        return self.linear(x, "joiner.encoder_proj")
