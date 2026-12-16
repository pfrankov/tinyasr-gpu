"""Packing for the en-ru-uk TZF3 checkpoint used by TinyASR."""

import io
import math
import struct
from pathlib import Path

import numpy as np

from .weights import verify


class Reader:
    def __init__(self, path):
        data = verify(Path(path).read_bytes())
        self.stream = io.BytesIO(data)
        if self.stream.read(4) != b"TZF3":
            raise ValueError("Expected the pinned TZF3 checkpoint")
        self.cfg = {self.text(): self.number("i") for _ in range(self.number())}
        self.meta = {self.text(): self.text() for _ in range(self.number())}
        self.arrays = {self.text(): self.tensor() for _ in range(self.number())}
        self.pieces = [self.text() for _ in range(self.number())]
        assert self.stream.tell() == len(data)
        assert self.meta["lang.1"] == "ru"

    def align(self):
        self.stream.read(-self.stream.tell() % 4)

    def number(self, kind="I"):
        return struct.unpack("<" + kind, self.stream.read(struct.calcsize("<" + kind)))[0]

    def text(self):
        return self.stream.read(self.number("H")).decode("utf8")

    def vec(self, n, dtype):
        self.align()
        data = self.stream.read(n * np.dtype(dtype).itemsize)
        return np.frombuffer(data, dtype=dtype, count=n)

    def tensor(self):
        integer = self.number("B")
        shape = [self.number() for _ in range(self.number("B"))]
        if not integer:
            return self.vec(math.prod(shape), "<f4").copy().reshape(shape)
        bits, group, half = self.number("B"), self.number(), self.number("B")
        rows, cols = shape[0], math.prod(shape[1:])
        count = rows * ((cols + group - 1) // group) * group
        if bits == 4:
            raw = self.vec((count + 1) // 2, "u1")
            raw = np.stack((raw & 15, raw >> 4), axis=1).reshape(-1)[:count].astype("i1") - 8
        else:
            assert bits == 8
            raw = self.vec(count, "i1")
        scales = self.vec(count // group, "<f2" if half else "<f4").astype("f4")
        result = (raw.reshape(-1, group) * scales[:, None]).reshape(rows, -1)
        return result[:, :cols].reshape(shape).copy()
