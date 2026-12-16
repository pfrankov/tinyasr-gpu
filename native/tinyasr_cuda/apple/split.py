"""Pipeline Metal front/back stages and a fixed-shape Core ML middle stage."""

from collections import deque
from concurrent.futures import ThreadPoolExecutor

import mlx.core as mx
import numpy as np

from ..input_audio import SR
from ..tzf import Reader
from . import kernels, tiles
from .decoder import Decoder
from .encoder import Encoder, reduce_time
from .engine import Engine

FAST_LIMIT = 10 * SR
FAST_SHAPES = (256, 384)
FULL_SHAPES = (512, 640, 800)


def adaptive(lengths, maximum):
    """Use odd frame counts so every window feeds the strided convolutions.

    A clip gets its own timeline independent of the longest clip in the batch.
    Even for a full 16s clip the gap is at most 331 samples between successive
    400-sample windows. Padding to a graph shape never adds audio duration.
    """
    top = FAST_SHAPES[0] if maximum <= FAST_LIMIT else FAST_SHAPES[1]
    cap = mx.where(lengths <= FAST_LIMIT, 2 * FAST_SHAPES[0] + 7, 2 * FAST_SHAPES[1] + 7)
    return mx.minimum((lengths + 159) // 320 * 2 + 1, cap), 2 * top + 7


def validity(lengths, t):
    """Validity and one-hot distance to the right edge for the 15-tap filters."""
    dist = lengths[:, None] - np.arange(t, dtype="i4")[None, :] - 1
    right = dist[:, None, :] == np.arange(15)[:, None]
    return np.concatenate([(dist >= 0)[:, None, :], right], axis=1)[:, :, None, :].astype("f2")


def coefficients(weights, lengths, t):
    """Fold partial groups' weights into the last real sample, as in reduce_time."""
    f = len(weights)
    values = np.broadcast_to(weights, (len(lengths), t // f, f)).copy()
    tail = (lengths - 1) % f
    for i, p in enumerate(tail):
        if p + 1 < f:
            row = values[i, (lengths[i] - 1) // f]
            row[p:] = 0
            row[p] = weights[p:].sum()
    return values.reshape(len(lengths), 1, 1, t).astype("f2")


def weights(source, index):
    # The checkpoint stores the logits for each reduction, not probabilities.
    raw = source.arrays[f"encoder.encoders.{index}.downsample.bias"].astype("f2").astype("f4")
    exp = np.exp(raw - raw.max())
    return exp / exp.sum()


class Middle:
    def __init__(self, source, fast):
        from .compiled import load, namespace

        self.batch = 8 if fast else 4
        self.weights = [weights(source, i) for i in (2, 3, 4)]
        self.models = {}
        self.plans = []
        root = namespace()
        for t in FAST_SHAPES if fast else FULL_SHAPES:
            self.models[t], plan = load(source, self.batch, t, root)
            self.plans.append(plan)

    def description(self):
        return {
            "stage": "zipformer_stacks_2_to_4",
            "compute_units": "CPU_AND_NE",
            "ne_preferred_convolutions": min(p["ne_preferred_convolutions"] for p in self.plans),
            "plans": self.plans,
        }

    def predict(self, x, lengths, t):
        b, d, n = x.shape
        data = x[:, :, None, :]
        if n != t or b != self.batch:
            data = np.zeros((self.batch, d, 1, t), dtype="f2")
            data[:b, :, 0, :n] = x
            lengths = np.pad(lengths, (0, self.batch - b), mode="edge")
        args = {
            "x": data,
            "valid4": validity((lengths + 3) // 4, t // 4),
            "valid8": validity((lengths + 7) // 8, t // 8),
            "coeff": np.concatenate([coefficients(w, lengths, t) for w in self.weights], axis=1),
        }
        output = self.models[t].predict(args)["states"]
        return output[:b, :, 0, :n]

    def __call__(self, x, lengths):
        n = x.shape[2]
        t = next((v for v in self.models if v >= n), None)
        if t is None or min(lengths) < 1 or max(lengths) > n:
            raise ValueError("Invalid Core ML input width or length")
        parts = [
            self.predict(x[i : i + self.batch], lengths[i : i + self.batch], t)
            for i in range(0, len(x), self.batch)
        ]
        return np.concatenate(parts) if len(parts) > 1 else parts[0]


class Outer(Encoder):
    def __init__(self, source, fast):
        super().__init__(source)
        self.fast = fast
        self.dw = mx.contiguous(
            self.w["encoder_embed.convnext.depthwise_conv.weight"].reshape(128, 49).T
        )
        self.transposed = {
            k[:-7]: mx.contiguous(v.reshape(v.shape[0], -1).T)
            for k, v in self.w.items()
            if k.endswith(
                (
                    "feed_forward1.out_proj.weight",
                    "feed_forward2.out_proj.weight",
                    "feed_forward3.out_proj.weight",
                    "pointwise_conv2.weight",
                )
            )
        }
        self.subsample_w = tiles.projections(self) if fast else {}
        mx.eval(self.dw, self.transposed, self.subsample_w)

    def activated(self, x, key):
        return tiles.project(
            x, self.w[key + ".weight"].reshape(-1, x.shape[-1]), self.w[key + ".bias"]
        )

    def residual(self, x, key, skip):
        return tiles.project(x, self.transposed[key], self.w[key + ".bias"], skip)

    def ff(self, x, p, i):
        key = p + f"feed_forward{i}."
        y = self.activated(x, key + "in_proj")
        return self.residual(y, key + "out_proj", x)

    def front(self, x, lens):
        if self.fast:
            h = tiles.apply(self, 4, tiles.zero(self, x), lens)
            z = tiles.apply(self, 7, h, lens)
        else:
            raw = self.subsample(x)
            valid = mx.arange(raw.shape[1])[None, :] < lens[:, None]
            z = mx.where(valid[:, :, None, None], raw, 0)
        p = "encoder_embed.convnext."
        y = tiles.dw(z, self.dw, self.w[p + "depthwise_conv.bias"])
        h = self.activated(y, p + "pointwise_conv1")
        v = self.residual(h, p + "pointwise_conv2", z)
        return self.linear(v.flatten(2), "encoder_embed.out")

    def start(self, pcm, lengths):
        if self.fast:
            counts, rows = adaptive(lengths, pcm.shape[1])
            feat = self.logmel(kernels.frames(pcm, lengths, self.window, counts, rows))
        else:
            counts = (lengths + 80) // 160
            feat = self.feats(pcm, lengths)
        lens = (counts - 7) // 2
        x = self.front(feat, lens)
        x = self.norm(x, "encoder_embed.out_norm") + self.w["lang_embed.weight"][1]
        x = self.stack(self.stack(x, lens, 0), lens, 1)
        return mx.contiguous(x.transpose(0, 2, 1)), lens

    def finish(self, states, lens):
        x = self.stack(states[:, :, :256], lens, 5)
        hidden = mx.concatenate([x, states[:, :, 256:]], axis=2)
        down = reduce_time(hidden, lens, 2, self.w["encoder.downsample_output.bias"])
        return self.linear(down, "joiner.encoder_proj"), (lens + 1) // 2


class SplitEngine(Engine):
    """Bound the in-flight work to a few batches on each accelerator."""

    def __init__(self, path, config, profile):
        if config.chunk > 16:
            raise ValueError("Use --chunk 8 to 16 for a split Metal/Core ML profile")
        if profile not in ("full-rate", "fast"):
            raise ValueError("Choose full-rate or fast")
        self.profile = profile
        self.config = config
        fast = profile == "fast"
        source = Reader(path)
        self.ane = Middle(source, fast)
        for key in list(source.arrays):
            if key.startswith(
                ("encoder.encoders.2.", "encoder.encoders.3.", "encoder.encoders.4.")
            ):
                del source.arrays[key]
        self.model = Outer(source, fast)
        self.decoder = Decoder(self.model)
        mx.synchronize()
        self.reset_peak()

    def reset_peak(self):
        super().reset_peak()
        self.valid_frames = 0
        self.original_frames = 0
        self.source_samples = 0

    def memory(self):
        return dict(
            **super().memory(),
            source_samples=self.source_samples,
            valid_mel_frames=self.valid_frames,
            full_rate_mel_frames=self.original_frames,
        )

    def recognize(self, clips, packed_groups=None):
        for clip in clips:
            n = len(clip.data)
            self.source_samples += n
            self.original_frames += (n + 80) // 160
            if self.profile != "fast":
                self.valid_frames += (n + 80) // 160
        return super().recognize(clips, packed_groups)

    def submit(self, executor, inputs):
        x, lens = inputs.popleft()
        states, counts = np.asarray(x), np.asarray(lens)
        if self.profile == "fast":
            # Reverse the 2:1 convolution's valid-length formula. Fast uses only odd counts.
            self.valid_frames += 2 * int(counts.sum()) + 7 * len(counts)
        return executor.submit(self.ane, states, counts), lens

    def finish(self, pending):
        future, lens = pending.popleft()
        values = mx.array(future.result()).transpose(0, 2, 1)
        result = self.model.finish(values, lens)
        mx.async_eval(result)
        return result

    def _encode(self, parts):
        inputs = deque()
        pending = deque()
        with ThreadPoolExecutor(max_workers=1) as executor:
            for _, pcm, lengths in parts:
                result = self.model.start(pcm, lengths)
                mx.async_eval(result)
                inputs.append(result)
                if len(inputs) > 3:
                    pending.append(self.submit(executor, inputs))
                if len(pending) > 2:
                    yield self.finish(pending)
            while inputs:
                pending.append(self.submit(executor, inputs))
                if len(pending) > 2:
                    yield self.finish(pending)
            while pending:
                yield self.finish(pending)
