"""Measure the native CUDA streaming path. A run directory must be new."""

import argparse
import hashlib
import json
import statistics
import time
from pathlib import Path

import numpy as np
import soundfile as sf
from cuda_report import describe
from tinyasr_cuda import backend, monitor
from tinyasr_cuda.download import digest as file_digest
from tinyasr_cuda.input_audio import SR, inputs, load_pcm
from tinyasr_cuda.packets import STEP, WINDOW
from tinyasr_cuda.score import score


def summary(values):
    return {f"p{p}": float(np.percentile(values, p)) for p in (50, 95, 99)}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_corpus(model, corpus, out):
    """Stream all inputs in filename order. A reset separates utterances."""
    target = out / (corpus.name + ".jsonl")
    consume = model.decoder.consume
    emitted = []

    def capture():
        tokens = consume()
        emitted.append(tokens[0])
        return tokens

    model.decoder.consume = capture
    try:
        with target.open("x", encoding="utf-8") as stream:
            for span in inputs(corpus / "audio"):
                pcm = load_pcm(span)[None]
                model.reset()
                emitted.clear()
                blocks = []
                for start in range(0, pcm.shape[1], STEP):
                    blocks.extend(model.push(pcm[:, start : start + STEP]))
                blocks.extend(model.finish())
                text = "".join(block[0] for block in blocks).strip()
                row = {
                    "file": span.name,
                    "duration_s": span.duration,
                    "text": text,
                    "packets": len(blocks),
                    "token_sha256": digest(json.dumps(emitted).encode()),
                }
                print(json.dumps(row, ensure_ascii=False), file=stream)
    finally:
        del model.decoder.consume
    return score(corpus / "references.tsv", target)


def stage_times(model, x, lead, steps):
    import torch

    # Separate instrumentation from user-visible timings. These are stream
    # spans including host dispatch gaps, not sums of individual kernel time.
    model.reset()
    model.push(x[:, :lead])
    events = [[torch.cuda.Event(enable_timing=True) for _ in range(4)] for _ in range(steps)]
    ids, before, after = [], [], []
    step, graph, consume = model.step, model.encoder_graph, model.decoder.consume

    # Time the actual input buffer, graph and text assembly paths. Keep the
    # leading mirror, noncontiguous lane strides and packet carry intact.
    class RecordEncoder:
        def replay(self):
            copied.record()
            graph.replay()
            encoded.record()

    def record_step(pcm):
        before.append((time.perf_counter() - begin) * 1000)
        start.record()
        return step(pcm)

    def record_decode():
        result = consume()
        decoded.record()
        ids.append(result)
        after.append(time.perf_counter())
        return result

    model.step = record_step
    model.encoder_graph = RecordEncoder()
    model.decoder.consume = record_decode
    try:
        for i, (start, copied, encoded, decoded) in enumerate(events):
            pos = lead + i * STEP
            part = x[:, pos : pos + STEP]
            begin = time.perf_counter()
            model.push(part)
            after[-1] = (time.perf_counter() - after[-1]) * 1000
    finally:
        del model.step, model.decoder.consume
        model.encoder_graph = graph
    model.synchronize()
    data = {
        k: summary([e[j].elapsed_time(e[j + 1]) for e in events])
        for j, k in enumerate(("copy_ms", "encoder_ms", "decoder_ms"))
    }
    data["tokens"] = digest(json.dumps(ids).encode())
    data["input_ms"] = summary(before)
    data["output_ms"] = summary(after)
    data["replays"] = sum(len(group[0]) // model.decoder.steps for group in ids)
    return data


def benchmark(args, batch, model):
    import torch

    # The first update also needs 2200 samples of lookahead. All lanes
    # receive distinct real audio. The tail is flushed at the end of a run.
    lead = WINDOW - STEP - 120
    n = args.steps * STEP + lead
    data, rate = sf.read(args.audio, frames=n + (batch - 1) * SR, dtype="float32")
    if data.shape != (n + (batch - 1) * SR,) or rate != SR:
        raise ValueError("Expected a sufficiently long mono WAV at 16 kHz")
    x = np.lib.stride_tricks.sliding_window_view(data, n)[::SR]
    model.reset()
    model.push(x[:, : lead + 12 * STEP])
    model.finish()
    model.synchronize()
    torch.cuda.reset_peak_memory_stats()
    all_ms, ttft, runs = [], [], []
    previous = None
    with monitor.sampling(True) as samples:
        for _ in range(args.runs):
            model.reset()
            model.synchronize()
            result, delays = [], []
            first = None
            started = time.time()
            start = time.perf_counter()
            model.push(x[:, :lead])
            for i in range(args.steps):
                pos = lead + i * STEP
                before = time.perf_counter()
                updates = model.push(x[:, pos : pos + STEP])
                now = time.perf_counter()
                if len(updates) != 1:
                    raise RuntimeError("An update must produce one output per stream")
                delays.append((now - before) * 1000)
                result.extend(updates)
                if first is None and any(s.strip() for s in updates[0]):
                    first = (now - start) * 1000
            result.extend(model.finish())
            model.synchronize()
            elapsed = time.perf_counter() - start
            actual = digest(json.dumps(result, ensure_ascii=False).encode())
            if first is None or (previous and actual != previous):
                raise RuntimeError("Missing or inconsistent output")
            previous = actual
            all_ms.extend(delays)
            ttft.append(first)
            runs.append(
                {
                    "sec": elapsed,
                    "started": started,
                    "first_ms": first,
                    "allocated_mib": torch.cuda.memory_allocated() / 2**20,
                    "throughput": n * batch / SR / elapsed,
                }
            )
    sec = statistics.median(row["sec"] for row in runs)
    return {
        "batch": batch,
        "seconds_per_lane": n / SR,
        "runs": runs,
        "text_sha256": previous,
        "step_ms": summary(all_ms),
        "first_ms": summary(ttft),
        "throughput": n * batch / SR / sec,
        "rtf": sec * SR / (n * batch),
        "peak_mib": torch.cuda.max_memory_allocated() / 2**20,
        "monitor": monitor.summarize(samples, runs),
        "stages": stage_times(model, x, lead, min(100, args.steps)),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--audio", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--score", type=Path, action="append", default=[])
    parser.add_argument("--batches", type=int, nargs="+", default=[1, 8, 32, 128])
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--steps", type=int, default=160)
    args = parser.parse_args()
    if not 1 <= args.runs <= 20 or not 16 <= args.steps <= 2000:
        parser.error("Use 1–20 runs and 16–2000 steps")
    if (
        len(args.batches) > 16
        or len(set(args.batches)) != len(args.batches)
        or not all(1 <= n <= 256 for n in args.batches)
    ):
        parser.error("Use at most 16 distinct batch sizes from 1 to 256")
    if args.score and 1 not in args.batches:
        parser.error("Include batch 1 for quality checks")
    if len(args.score) > 2 or len({p.name for p in args.score}) != len(args.score):
        parser.error("Pass each FLEURS split once")
    args.output.mkdir(exist_ok=False, parents=True)
    backend.initialize("cuda")

    info = {
        **describe(args.model, args.score),
        "audio_sha256": file_digest(args.audio),
        "steps": args.steps,
        "timings": [],
        "quality": {},
    }
    for batch in args.batches:
        start = time.perf_counter()
        model = backend.stream_for("cuda", args.model, batch)
        model.synchronize()
        setup = time.perf_counter() - start
        row = benchmark(args, batch, model)
        row["setup_s"] = setup
        print(json.dumps(row), flush=True)
        info["timings"].append(row)
        if batch == 1:
            for corpus in args.score:
                result = check_corpus(model, corpus, args.output)
                print(corpus.name, json.dumps(result), flush=True)
                info["quality"][corpus.name] = result
        del model
        (args.output / "summary.json").write_text(json.dumps(info, indent=2) + "\n")


if __name__ == "__main__":
    main()
