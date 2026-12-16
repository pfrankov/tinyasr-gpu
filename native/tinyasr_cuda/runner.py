"""Directory to ordered UTF-8 transcripts, limited read-ahead, no discarded fragments."""

import json
import tempfile
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from pathlib import Path

from .input_audio import SR, inputs, prepare


@dataclass
class Metrics:
    files: int = 0
    empty: int = 0
    parts: int = 0
    empty_parts: int = 0
    audio_s: float = 0.0
    nonempty_audio_s: float = 0.0
    input_wait_s: float = 0.0
    recognition_s: float = 0.0


class Writer:
    def __init__(self, stream, metrics):
        self.stream = stream
        self.metrics = metrics
        self.texts = []
        self.gaps = []
        self.position = 0

    def emit(self, clip, text):
        if clip.start != self.position:
            raise RuntimeError("Gap or overlap in source coverage")
        self.position += len(clip.data)
        self.metrics.parts += 1
        if text.strip():
            self.texts.append(text.strip())
        else:
            self.metrics.empty_parts += 1
            base = clip.source.start / clip.source.rate
            self.gaps.append([base + clip.start / SR, base + self.position / SR])
        if clip.final:
            self.close_span(clip.source)

    def close_span(self, span):
        if abs(self.position - round(span.duration * SR)) > 1:
            raise RuntimeError("Incomplete file")
        self.position = 0
        if not span.last:
            return
        text = " ".join(self.texts)
        duration = (span.start + span.frames) / span.rate
        row = {"file": span.name, "duration_s": duration, "text": text, "empty_ranges_s": self.gaps}
        self.stream.write(json.dumps(row, ensure_ascii=False) + "\n")
        self.metrics.files += 1
        self.metrics.audio_s += duration
        if text:
            self.metrics.nonempty_audio_s += duration
        else:
            self.metrics.empty += 1
        self.texts = []
        self.gaps = []


def prepared(ex, spans, cfg, metrics):
    spans = iter(spans)
    ahead = 0.0
    done = False
    jobs = deque()
    while jobs or not done:
        while not done and ahead < cfg.prefetch and len(jobs) < 256:
            span = next(spans, None)
            if span is None:
                done = True
                break
            ahead += span.duration
            jobs.append((ex.submit(prepare, span, cfg.chunk), span.duration))
        if jobs:
            future, duration = jobs.popleft()
            t = time.perf_counter()
            clips = future.result()
            metrics.input_wait_s += time.perf_counter() - t
            ahead -= duration
            yield from clips


def windows(clips, size):
    current = []
    for c in clips:
        current.append(c)
        if len(current) == size:
            yield current
            current = []
    if current:
        yield current


def read_windows(engine, spans, metrics):
    cfg = engine.config
    with ThreadPoolExecutor(cfg.workers) as ex:
        for clips in windows(prepared(ex, spans, cfg, metrics), cfg.window):
            yield clips, None


def preload(engine, spans, limit):
    """Upload bounded PCM only. Feature extraction and recognition run on every pass."""
    queue = []
    size = 0
    engine.synchronize()
    start = time.perf_counter()
    for clips, _ in read_windows(engine, spans, Metrics()):
        groups = []
        for group, parts in engine.groups(clips):
            tensors = []
            for offset, pcm, lengths in parts:
                size += pcm.nbytes + lengths.nbytes
                if size > limit:
                    raise ValueError(
                        f"PCM exceeds {limit} bytes. Use a smaller corpus or omit --preload-pcm"
                    )
                tensors.append((offset, pcm, lengths))
            groups.append((group, tensors))
        queue.append((clips, groups))
    engine.synchronize()
    return queue, {"uploaded_bytes": size, "read_cut_upload_s": time.perf_counter() - start}


def process(engine, source, stream, metrics):
    writer = Writer(stream, metrics)
    for clips, packed_groups in source:
        t = time.perf_counter()
        texts = engine.recognize(clips, packed_groups)
        metrics.recognition_s += time.perf_counter() - t
        for clip, text in zip(clips, texts, strict=True):
            writer.emit(clip, text)
    if writer.position or writer.texts or writer.gaps or not metrics.files:
        raise RuntimeError("No complete output")
    return metrics


def measure(engine, spans, output, *, queue=None, cycles=1):
    output = Path(output)
    if output.exists():
        raise FileExistsError(output)
    output.parent.mkdir(exist_ok=True, parents=True)
    engine.synchronize()
    engine.reset_peak()
    cpu = time.process_time()
    start_utc = time.time()
    start = time.perf_counter()
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent) as temp:
        metrics = Metrics()
        if queue is None:
            source = read_windows(engine, spans, metrics)
        else:
            source = (entry for _ in range(cycles) for entry in queue)
        process(engine, source, temp, metrics)
        temp.flush()
        engine.synchronize()
        output.hardlink_to(temp.name)
    elapsed = time.perf_counter() - start
    return dict(
        **asdict(engine.config),
        **asdict(metrics),
        started=start_utc,
        sec=elapsed,
        x=metrics.nonempty_audio_s / elapsed,
        cpu=(time.process_time() - cpu) / elapsed,
        **engine.memory(),
    )


def directory(engine, root, output):
    return measure(engine, inputs(root), output)
