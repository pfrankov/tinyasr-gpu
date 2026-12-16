"""Common bounded batch packing for the CUDA and Apple Silicon engines."""

import numpy as np

from .input_audio import SR


def batches(items, config):
    start = 0
    while start < len(items):
        take = min(config.batch, len(items) - start)
        while take > 1 and len(items[start + take - 1][1].data) * take > config.seconds * SR:
            take -= 1
        yield start, items[start : start + take]
        start += take


def fill(view, items, direct):
    lengths = []
    for i, (_, clip) in enumerate(items):
        count = len(clip.data)
        if not direct and clip.data.dtype == np.int16:
            np.multiply(clip.data, np.float32(1 / 32768), out=view[i, :count])
        else:
            view[i, :count] = clip.data
        view[i, count:] = 0
        lengths.append(count)
    return lengths


class BatchRecognizer:
    """Sort within a bounded window, then restore the input order for output."""

    def groups(self, clips):
        """Only waveform tensors and their sample counts can be materialized ahead."""
        ordered = sorted(enumerate(clips), key=lambda p: len(p[1].data))
        for i in range(0, len(ordered), self.config.decode):
            group = ordered[i : i + self.config.decode]
            yield group, self._parts(group)

    def recognize(self, clips, packed_groups=None):
        groups = self.groups(clips) if packed_groups is None else packed_groups
        texts = [None] * len(clips)
        for group, parts in groups:
            hyps = self.decoder.decode(*self.encode(group, parts))
            for (index, _), text in zip(group, hyps, strict=True):
                texts[index] = text
        return texts
