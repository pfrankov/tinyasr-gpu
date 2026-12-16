"""Small accelerator regression checks using two independent real recordings."""

import argparse
import json
import tempfile
from pathlib import Path

import numpy as np

from tinyasr_cuda.backend import (
    DEVICES,
    PROFILES,
    engine_for,
    initialize,
    resolve_device,
    stream_for,
)
from tinyasr_cuda.config import Config
from tinyasr_cuda.input_audio import Clip, inputs, load_pcm
from tinyasr_cuda.runner import directory
from tinyasr_cuda.weights import PATH


def feed(model, pcm, block):
    model.reset()
    output = [[] for _ in range(pcm.shape[0])]

    def consume(groups):
        for chunk in groups:
            for dest, part in zip(output, chunk, strict=True):
                dest.append(part)

    for i in range(0, pcm.shape[-1], block):
        consume(model.push(pcm[:, i : i + block]))
    consume(model.finish())
    try:
        model.push(pcm[:, :1])
    except ValueError:
        pass
    else:
        raise AssertionError("End-of-input was ignored")
    return ["".join(txt).strip() for txt in output]


def online(root, device):
    data = iter(inputs(root))
    a, b = load_pcm(next(data)), load_pcm(next(data))
    n = min(len(a), len(b), 16000 * 8)
    pcm = np.stack([a[:n], b[:n]])
    stream = stream_for(device, PATH, 2)
    first = feed(stream, pcm, 320)
    assert all(first) and first[0] != first[1]
    assert first == feed(stream, pcm, 731)
    assert first == feed(stream, pcm[::-1], 5119)[::-1]
    assert first == feed(stream, pcm, 16000)
    print("Streaming reset, channel isolation, end-of-input and transport block invariance OK")


def representation(engine, rows):
    """The native PCM16 path must preserve the float32 waveform seen by the model."""
    pcm = []
    normalized = []
    for row in rows[:2]:
        data = load_pcm(row)[: 16 * 16000]
        signed = np.clip(np.rint(data * 32768), -32768, 32767).astype(np.int16)
        pcm.append(Clip(row, 0, signed, True))
        normalized.append(Clip(row, 0, signed.astype(np.float32) / 32768, True))
    reference = engine.recognize(normalized)
    assert all(reference)
    assert engine.recognize(pcm) == reference
    assert engine.recognize([pcm[0], normalized[1]]) == reference
    print("PCM16, mixed batches and normalized float input match")


def offline(root, device, profile):
    engine = engine_for(device, PATH, Config(batch=2, decode=2, window=2), 0.2, profile=profile)
    data = iter(inputs(root))
    with tempfile.TemporaryDirectory() as folder:
        from tinyasr_cuda.runner import measure

        out = Path(folder) / "out.jsonl"
        rows = [next(data) for _ in range(3)]
        representation(engine, rows)
        run = measure(engine, iter(rows), out)
        result = [json.loads(line) for line in out.read_text().splitlines()]
        assert [x["file"] for x in result] == [s.name for s in rows]
        assert run["files"] == 3 and run["empty"] == 0
        try:
            directory(engine, root, out)
        except FileExistsError:
            pass
        else:
            raise AssertionError("Overwrote previous output")
        assert len(out.read_text().splitlines()) == 3
    print("Restored order, partial batch, nonempty transcripts and output protection OK")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("fleurs_test_wav_dir", type=Path)
    p.add_argument("--device", choices=DEVICES)
    p.add_argument("--profile", choices=PROFILES, default="standard")
    args = p.parse_args()
    args.device = resolve_device(args.device, args.profile)
    initialize(args.device, 0.2)
    offline(args.fleurs_test_wav_dir, args.device, args.profile)
    if args.profile == "standard":
        online(args.fleurs_test_wav_dir, args.device)
