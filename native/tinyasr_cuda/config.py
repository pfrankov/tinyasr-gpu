"""Resource limits and defaults for one GPU."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    batch: int = 48
    seconds: int = 600
    decode: int = 256
    window: int = 768
    chunk: int = 16
    workers: int = 4
    prefetch: int = 15000

    def __post_init__(self):
        if not 1 <= self.batch <= self.decode <= 1024 or not self.decode <= self.window <= 4096:
            raise ValueError("Require 1 <= batch <= decode <= 1024 and decode <= window <= 4096")
        if not 8 <= self.chunk <= 40 or not self.chunk <= self.seconds <= 1400:
            raise ValueError("Use 8–40 s chunks and a 1-batch budget from chunk to 1400 seconds")
        if not 1 <= self.workers <= 16 or not 1 <= self.prefetch <= 30000:
            raise ValueError("Use 1–16 readers and a 1–30000 audio-second prefetch limit")
