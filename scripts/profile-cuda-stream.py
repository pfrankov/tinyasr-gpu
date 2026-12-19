"""Inspect the actual captured CUDA graphs or mark a warm decoder span for Nsight."""

import argparse
import hashlib
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf
from tinyasr_cuda import backend
from tinyasr_cuda.packets import STEP, WINDOW


def inspect(torch, model, directory):
    # PyTorch normally releases the source graph after instantiation.
    graph = torch.cuda.CUDAGraph

    def keep():
        handle = graph(keep_graph=True)
        handle.enable_debug_mode()
        return handle

    directory.mkdir(parents=True)
    with patch.object(torch.cuda, "CUDAGraph", keep):
        stream = backend.stream_for("cuda", model, 8)

    for key, handle in (("encoder", stream.encoder_graph), ("decoder", stream.decoder.graph)):
        path = directory / f"{key}.dot"
        handle.instantiate()
        handle.debug_dump(str(path))
        count = path.read_text().count('label="{KERNEL')
        if not count:
            raise RuntimeError(f"Unrecognized graph format in {path}")
        print(key, count, "kernel nodes")


def profile(torch, model, audio):
    batch, steps = 8, 32
    stream = backend.stream_for("cuda", model, batch)
    needed = (batch - 1) * 16000 + (steps - 1) * STEP + WINDOW
    pcm, rate = sf.read(audio, frames=needed, dtype="float32")
    if rate != 16000 or pcm.shape != (needed,):
        raise ValueError("Use a mono 16 kHz file at least 18 seconds long")
    # Cache encoder outputs. Only the copy and the decoder belong to the trace.
    blocks = []
    for i in range(steps):
        x = np.stack(
            [pcm[j * rate + i * STEP : j * rate + i * STEP + WINDOW] for j in range(batch)]
        )
        stream.pcm.copy_(torch.from_numpy(x))
        stream.encoder_graph.replay()
        blocks.append(stream.decoder.ep.clone())

    def replay():
        ids = []
        for block in blocks:
            stream.decoder.ep.copy_(block)
            ids.append(stream.decoder.consume())
        return ids

    expected = replay()
    stream.reset()
    torch.cuda.synchronize()
    with torch.cuda.profiler.profile(), torch.cuda.nvtx.range("decoder"):
        actual = replay()
        torch.cuda.synchronize()
    if expected != actual:
        raise RuntimeError("Different tokens after warm-up")
    print("replays", sum(len(chunk[0]) // stream.decoder.steps for chunk in actual))
    print("tokens", hashlib.sha256(json.dumps(actual).encode()).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--graphs", type=Path, help="Write both graphs to a new directory")
    mode.add_argument("--audio", type=Path, help="Capture the decoder for eight offset channels")
    args = parser.parse_args()
    backend.initialize("cuda")
    import torch

    with torch.inference_mode():
        if args.graphs:
            inspect(torch, args.model, args.graphs)
        else:
            profile(torch, args.model, args.audio)
