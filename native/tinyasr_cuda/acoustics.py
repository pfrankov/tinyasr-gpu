"""Shared 16 kHz log-mel filter bank."""

import numpy as np


def mel_filter():
    edge = 1127 * np.log1p(np.array([20.0, 7600.0]) / 700.0)
    hz = np.arange(256) * (16000.0 / 512)
    points = 1127 * np.log1p(hz / 700.0)
    breaks = np.linspace(*edge, 82)
    up = (points[:, None] - breaks[:-2]) / (breaks[1] - breaks[0])
    return np.maximum(0.0, np.minimum(up, 2 - up)).astype("f4")
