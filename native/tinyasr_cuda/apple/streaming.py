"""Incremental Metal Zipformer with fixed-size attention and convolution history."""

import mlx.core as mx

from ..packets import WINDOW, BufferedStream
from .decoder import Decoder
from .encoder import Encoder, glu, lerp, rel_pos
from .kernels import online_attention, online_dw, swoosh


class OnlineEncoder(Encoder):
    def __init__(self, path, batch, device):
        super().__init__(path, online=True, hybrid=device == "metal-ane")
        self.batch = batch
        self.left = self.cfg["left_context"]
        self.step = self.cfg["chunk"]
        if (self.left, self.step) != (128, 16):
            raise ValueError("Unexpected streaming context")
        self.ane = None
        if device == "metal-ane":
            from .ane import OnlineFrontend

            self.ane = OnlineFrontend(self.embedding, batch)
        self.pos = {}
        self.prepare_positions()
        self.compiled = mx.compile(self.forward)
        self.reset()

    def prepare_positions(self):
        for i in range(6):
            f = self.cfg[f"downsampling_factor.{i}"]
            t, left = self.step // f, self.left // f
            h = self.cfg[f"num_heads.{i}"]
            pe = rel_pos(t + left, self.cfg["pos_dim"])[: left + 2 * t - 1]
            root = f"encoder.encoders.{i}." + ("encoder." if f > 1 else "")
            for j in range(self.cfg[f"num_encoder_layers.{i}"]):
                p = root + f"layers.{j}."
                rel = self.linear(pe, p + "self_attn_weights.linear_pos")
                self.pos[p] = mx.contiguous(rel.reshape(-1, h, 4).transpose(1, 2, 0))
        mx.eval(self.pos)

    def reset(self):
        self.history = {}
        self.frames = 0
        self.cache = mx.zeros((self.batch, 3, 19, 128), dtype=mx.float16)
        if self.ane is not None:
            self.ane.reset()

    def remember(self, key, x, keep):
        past = self._inputs.get(key)
        if past is None:
            past = mx.zeros((self.batch, keep, x.shape[2]), dtype=x.dtype)
        both = mx.concatenate([past, x], axis=1)
        self._outputs[key] = mx.contiguous(both[:, -keep:])
        return both

    def context(self, key, x, attention):
        return self.remember(key, x, attention.shape[-1] - x.shape[1])

    def features(self, pcm):
        x = mx.as_strided(pcm, (self.batch, 45, 400), (WINDOW, 160, 1))
        x = x - mx.mean(x, axis=-1, keepdims=True)
        prev = mx.concatenate([x[:, :, :1], x[:, :, :-1]], axis=2)
        return self.logmel((x - 0.97 * prev) * self.window)

    def front_online(self, x):
        if self.ane is not None:
            return self.ane(x)
        rows = mx.concatenate([self.cache, self.subsample(x)], axis=1)
        self.cache = mx.contiguous(rows[:, self.step : self.step + 3])
        p = "encoder_embed.convnext."
        v = mx.conv2d(rows, self.w[p + "depthwise_conv.weight"], padding=(0, 3), groups=128)
        h = swoosh(self.linear(v + self.w[p + "depthwise_conv.bias"], p + "pointwise_conv1"), True)
        y = rows[:, 3:-3] + self.linear(h, p + "pointwise_conv2")
        return self.linear(y.flatten(2), "encoder_embed.out")

    def weights(self, x, base, heads, mask):
        raw = self.linear(x, base + "self_attn_weights.in_proj")
        k = raw[:, :, 32 * heads : 64 * heads]
        history = self.remember(base + "key", k, mask.shape[-1] - x.shape[1])
        return online_attention(raw, history, self.pos[base], mask)

    def conv(self, x, p, lens):
        u, v = mx.split(self.linear(x, p + "in_proj"), 2, axis=-1)
        params = self.conv_params[p + "depthwise_conv."]
        buf = self.remember(p + "causal", glu(u, v), params[1].shape[0] // 2)
        return x + self.linear(online_dw(buf, params), p + "out_proj")

    def online_stack(self, x, i, processed):
        f = self.cfg[f"downsampling_factor.{i}"]
        d = self.cfg[f"encoder_dim.{i}"]
        x = mx.pad(x, [(0, 0), (0, 0), (0, d - x.shape[2])]) if d > x.shape[2] else x[:, :, :d]
        p = f"encoder.encoders.{i}."
        if f > 1:
            orig = x
            z = x.reshape(self.batch, -1, f, d) * self.w[p + "downsample.bias"][:, None]
            x = mx.sum(z.astype(mx.float32), axis=2).astype(mx.float16)
        left = self.left // f
        mask = mx.arange(x.shape[1] + left)[None, :] * f + processed[:, None] < self.left
        root = p + ("encoder." if f > 1 else "")
        for j in range(self.cfg[f"num_encoder_layers.{i}"]):
            x = self.layer(x, root + f"layers.{j}.", self.cfg[f"num_heads.{i}"], mask)
        if f > 1:
            x = lerp(orig, mx.repeat(x, f, axis=1), self.w[p + "out_combiner.bypass_scale"])
        return x

    def forward(self, x, processed, history):
        self._inputs = history
        self._outputs = {}
        x = self.norm(x, "encoder_embed.out_norm") + self.w["lang_embed.weight"][1]
        keep = []
        for i in range(6):
            x = self.online_stack(x, i, processed)
            if i == 3:
                keep.append(x[:, :, 384:])
            if i == 4:
                keep.append(x[:, :, 256:])
        x = mx.concatenate([x, keep[1], keep[0]], axis=2).reshape(self.batch, 8, 2, 512)
        x = mx.sum(
            (x * self.w["encoder.downsample_output.bias"][:, None]).astype(mx.float32), axis=2
        ).astype(mx.float16)
        return self.linear(x, "joiner.encoder_proj"), self._outputs

    def push(self, pcm):
        x = self.front_online(self.features(pcm))
        processed = mx.full((self.batch,), min(self.frames * self.step, self.left), dtype=mx.int32)
        y, self.history = self.compiled(x, processed, self.history)
        self.frames += 1
        mx.async_eval(y, self.history, self.cache)
        return y


class Stream(BufferedStream):
    synchronize = staticmethod(mx.synchronize)

    def __init__(self, path, batch=1, device="metal"):
        if not 1 <= batch <= 256:
            raise ValueError("Expected 1–256 simultaneous streams")
        self.batch = batch
        self.model = OnlineEncoder(path, batch, device)
        self.decoder = Decoder(self.model, steps=4)
        self.lens = mx.full((batch,), 8, dtype=mx.int32)
        self.reset()

    def reset(self):
        self.model.reset()
        self.state = self.decoder.initial(self.batch)
        self.reset_input()

    def step(self, pcm):
        v = self.model.push(mx.array(pcm))
        state, sequences = self.decoder.consume(v, self.lens, self.state)
        self.state = [state[0] - 8, *state[1:]]
        self.frames += 1
        return [
            "".join(self.model.pieces[i] for i in row if i not in (0, 12)).replace("▁", " ")
            for row in sequences
        ]
