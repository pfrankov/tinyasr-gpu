"""Read bounded spans, convert to 16 kHz, and choose quiet split points."""

import itertools
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
import soxr

SR = 16000
BLOCK = 320


@dataclass(frozen=True)
class Span:
    path: Path
    name: str
    rate: int
    start: int
    frames: int
    last: bool

    @property
    def duration(self):
        return self.frames / self.rate


@dataclass
class Clip:
    source: Span
    start: int
    data: np.ndarray
    final: bool


def inputs(root):
    root = Path(root)
    if root.is_file():
        paths = [root]
        root = root.parent
    else:
        paths = sorted(
            p for p in root.rglob("*") if p.suffix.lower() in {".flac", ".wav"} and p.is_file()
        )
    if not paths:
        raise ValueError("No WAV or FLAC audio found.")
    for path in paths:
        yield from spans(path, path.relative_to(root).as_posix())


def spans(path, name):
    info = sf.info(path)
    if info.format not in {"WAV", "WAVEX", "RF64", "FLAC"} or info.channels not in (1, 2):
        raise ValueError(f"Expected a mono/stereo WAV or FLAC: {path}")
    if not 8000 <= info.samplerate <= 96000 or info.frames <= 0:
        raise ValueError(f"Invalid number of frames or sample rate: {path}")
    # Divide a very large input into bounded, contiguous reads of at most 15 min.
    pieces = math.ceil(info.frames / (info.samplerate * 900))
    for i in range(pieces):
        a, b = i * info.frames // pieces, (i + 1) * info.frames // pieces
        yield Span(path, name, info.samplerate, a, b - a, i + 1 == pieces)


def convert(sound, span):
    resampler = soxr.ResampleStream(span.rate, SR, 1, dtype="float32", quality="MQ")
    pieces = []
    remaining = span.frames
    while remaining:
        samples = sound.read(frames=min(2**18, remaining), dtype="float32")
        if not len(samples):
            raise OSError("Audio ended before the reported sample count")
        remaining -= len(samples)
        if samples.ndim == 2:
            samples = (samples[:, 0] + samples[:, 1]) * 0.5
        pieces.append(resampler.resample_chunk(samples, last=not remaining))
    return np.concatenate(pieces)


def load_pcm(span, native=False):
    with sf.SoundFile(span.path) as sound:
        if sound.samplerate != span.rate or sound.channels not in (1, 2):
            raise ValueError(f"Changed input: {span.path}")
        if span.start:
            sound.seek(span.start)
        if sound.samplerate == SR and sound.channels == 1:
            dtype = "int16" if native and sound.subtype == "PCM_16" else "float32"
            data = sound.read(frames=span.frames, dtype=dtype)
        else:
            data = convert(sound, span)
    if abs(len(data) - round(span.duration * SR)) > 1 or not np.isfinite(data).all():
        raise ValueError(f"Corrupt or truncated audio: {span.path}")
    if len(data) < 2560:
        raise ValueError(f"TinyASR needs at least 160 ms of audio: {span.path}")
    return data


def cut_ranges(x, seconds):
    if not 8 <= seconds <= 40:
        raise ValueError("Chunk limit must be between 8 and 40 s")
    if len(x) <= seconds * SR:
        return [(0, len(x))]
    whole = len(x) // BLOCK
    blocks = x[: whole * BLOCK].reshape(whole, BLOCK)
    power = np.einsum("ij,ij->i", blocks, blocks, dtype=np.float32)
    energy = np.convolve(power, np.ones(6), mode="same")
    width = seconds * SR // BLOCK
    pos = 0
    limits = [0]
    while len(x) - pos * BLOCK > seconds * SR:
        # Keep every sample exactly once and leave at least 2 s for the last part.
        stop = min(pos + width, whole - 100)
        start = pos + int(width * 0.63)
        part = energy[start : stop + 1]
        pos = start + int(np.argmin(part))
        limits.append(pos * BLOCK)
    limits.append(len(x))
    return list(itertools.pairwise(limits))


def prepare(span, seconds):
    pcm = load_pcm(span, native=True)
    return [Clip(span, a, pcm[a:b], b == len(pcm)) for a, b in cut_ranges(pcm, seconds)]
