"""Fixed 320 ms updates over arbitrary 16 kHz blocks, shared by both accelerators."""

import numpy as np

STEP = 5120
WINDOW = 7440


class BufferedStream:
    def reset_input(self):
        self.pending = np.zeros((self.batch, 0), dtype="f4")
        self.leading = True
        self.finished = False
        self.frames = 0
        self.samples = 0

    def push(self, pcm):
        if self.finished:
            raise ValueError("Already finished")
        if pcm.ndim != 2 or pcm.shape[0] != self.batch or pcm.dtype != np.float32:
            raise ValueError("Use a [batch, samples] float32 array at 16 kHz")
        if not np.isfinite(pcm).all():
            raise ValueError("Non-finite audio")
        self.samples += pcm.shape[1]
        self.pending = np.concatenate((self.pending, pcm), axis=1)
        if self.leading and self.pending.shape[1] >= 120:
            self.pending = np.concatenate((self.pending[:, :120][:, ::-1], self.pending), axis=1)
            self.leading = False
        start = 0
        pieces = []
        while start + WINDOW <= self.pending.shape[1]:
            pieces.append(self.step(self.pending[:, start : start + WINDOW]))
            start += STEP
        if start:
            self.pending = self.pending[:, start:].copy()
        return pieces

    def finish(self):
        """Use TinyASR's one-second tail to flush the recognizer.

        The emitted update count includes this padding. Restore the original
        sample count because the tail is never part of the audio duration.
        """
        if self.finished:
            raise ValueError("Already finished")
        original = self.samples
        result = self.push(np.zeros((self.batch, 16000), dtype="f4"))
        if (self.samples + 80) // 160 >= self.frames * 32 + 45:
            pad = WINDOW - self.pending.shape[1]
            result.append(self.step(np.pad(self.pending, ((0, 0), (0, pad)))))
        self.samples = original
        self.finished = True
        return result
