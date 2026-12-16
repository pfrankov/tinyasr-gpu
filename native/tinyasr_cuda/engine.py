"""One resident FP16 acoustic model and a fixed-size CUDA Graph TDT decoder."""

import math

import numpy as np
import torch

from .batching import BatchRecognizer, batches, fill
from .decoder import Decoder
from .encoder import Encoder


@torch.inference_mode()
def packed(items):
    n = len(items[-1][1].data)
    direct = all(c.data.dtype == np.int16 for _, c in items)
    dtype = torch.int16 if direct else torch.float32
    pcm = torch.empty((len(items), n), dtype=dtype, pin_memory=True)
    lengths = fill(pcm.numpy(), items, direct)
    return pcm.cuda(non_blocking=True), torch.tensor(lengths, pin_memory=True).cuda(
        non_blocking=True
    )


class Engine(BatchRecognizer):
    @torch.inference_mode()
    def __init__(self, path, config):
        if not torch.cuda.is_available():
            raise RuntimeError("A working NVIDIA CUDA device is required")
        torch.set_num_threads(1)
        self.config = config
        self.model = Encoder(path)
        self.decoder = Decoder(self.model, config.decode, steps=16)
        self.decoder.capture()
        torch.cuda.synchronize()

        self.copy_stream = torch.cuda.Stream()

    def _parts(self, group):
        # A host upload can overlap the preceding encoder call. Retain the
        # storage on the consuming stream until all its kernels have completed.
        active = torch.cuda.current_stream()
        for i, items in batches(group, self.config):
            with torch.cuda.stream(self.copy_stream):
                pcm, lengths = packed(items)
            active.wait_stream(self.copy_stream)
            pcm.record_stream(active)
            lengths.record_stream(active)
            yield i, pcm, lengths

    synchronize = staticmethod(torch.cuda.synchronize)
    reset_peak = staticmethod(torch.cuda.reset_peak_memory_stats)

    @staticmethod
    def memory():
        return {
            "gpu_peak_mib": torch.cuda.max_memory_allocated() / 2**20,
            "gpu_reserved_mib": torch.cuda.max_memory_reserved() / 2**20,
        }

    def encode(self, group, parts):
        top = math.ceil(len(group[-1][1].data) / 640)
        ep = torch.zeros((len(group), top, 512), dtype=self.model.dtype, device="cuda")
        lens = torch.empty(len(group), dtype=torch.long, device="cuda")
        for i, pcm, lengths in parts:
            y, encoded_lengths = self.model(pcm, lengths)
            x = self.model.linear(y, "joiner.encoder_proj")
            j = i + pcm.shape[0]
            ep[i:j, : x.shape[1]].copy_(x)
            lens[i:j].copy_(encoded_lengths)
        return ep, lens

    @torch.inference_mode()
    def recognize(self, clips, packed_groups=None):
        return super().recognize(clips, packed_groups)
