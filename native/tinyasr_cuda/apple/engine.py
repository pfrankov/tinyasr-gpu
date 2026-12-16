"""One resident MLX model, bounded encoder calls and variable-width TDT groups."""

import mlx.core as mx
import numpy as np

from ..batching import BatchRecognizer, batches, fill
from .decoder import Decoder
from .encoder import Encoder


def packed(items):
    n = len(items[-1][1].data)
    direct = all(c.data.dtype == np.int16 for _, c in items)
    data = np.empty((len(items), n), dtype=np.int16 if direct else np.float32)
    lengths = fill(data, items, direct)
    return mx.array(data), mx.array(lengths, dtype=mx.int32)


class Engine(BatchRecognizer):
    synchronize = staticmethod(mx.synchronize)
    reset_peak = staticmethod(mx.reset_peak_memory)

    def __init__(self, path, config, device="metal"):
        self.config = config
        self.model = Encoder(path, hybrid=device == "metal-ane")
        self.decoder = Decoder(self.model)
        self.ane = None
        if device == "metal-ane":
            from .ane import Frontend

            self.ane = Frontend(self.model.embedding, config.chunk)
        mx.synchronize()

    @staticmethod
    def memory():
        return {
            "mlx_peak_mib": mx.get_peak_memory() / 2**20,
            "mlx_cache_mib": mx.get_cache_memory() / 2**20,
        }

    def _parts(self, group):
        for i, items in batches(group, self.config):
            pcm, lengths = packed(items)
            yield i, pcm, lengths

    def _encode(self, parts):
        if self.ane is not None:
            yield from self.ane.run(self.model, parts)
            return
        for _, pcm, lengths in parts:
            y, lens = self.model(pcm, lengths)
            mx.async_eval(y, lens)
            yield y, lens

    def encode(self, group, parts):
        values, lengths = zip(*self._encode(parts))
        t = max(x.shape[1] for x in values)
        # Reuse the compiled TDT loop across similar lengths.
        top = (t + 31) // 32 * 32
        padded = [mx.pad(x, [(0, 0), (0, top - x.shape[1]), (0, 0)]) for x in values]
        return mx.concatenate(padded), mx.concatenate(lengths)
