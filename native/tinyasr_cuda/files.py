"""Write a complete transcript atomically. Plain text accepts a single recording."""

import json
import math
import statistics
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

import soundfile as sf

from .backend import engine_for, stream_for
from .input_audio import inputs, spans
from .runner import measure


def validate(args):
    if args.output.suffix.lower() not in (".jsonl", ".txt"):
        raise ValueError("Choose .txt or .jsonl for output")
    if args.output.suffix.lower() == ".txt" and not args.input.is_file():
        raise ValueError("Use JSONL for multiple recordings")
    args.output.parent.mkdir(exist_ok=True, parents=True)


def publish(row, dest):
    content = row["text"] if dest.suffix.lower() == ".txt" else json.dumps(row, ensure_ascii=False)
    with tempfile.NamedTemporaryFile(mode="w", dir=dest.parent, encoding="utf-8") as stage:
        stage.write(content + "\n")
        stage.flush()
        dest.hardlink_to(stage.name)


@contextmanager
def decoded(path):
    """A single M4A uses the same canonical PCM16 waveform as a prepared WAV."""
    if not path.is_file() or path.suffix.lower() != ".m4a":
        yield path, 0.0
        return
    start = time.perf_counter()
    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "audio.wav"
        command = [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-xerror",
            "-n",
            "-protocol_whitelist",
            "file",
            "-i",
            str(path.absolute()),
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            "-map_metadata",
            "-1",
            str(target),
        ]
        try:
            subprocess.run(command, check=True)
        except FileNotFoundError as e:
            raise RuntimeError(
                "M4A input requires ffmpeg on PATH. You can also supply WAV or FLAC."
            ) from e
        except subprocess.CalledProcessError as e:
            raise ValueError(f"Could not decode {path.name} with ffmpeg") from e
        yield target, time.perf_counter() - start


def transcribe(args, config):
    validate(args)
    start = time.perf_counter()
    engine = engine_for(args.device, args.model, config, profile=args.profile)
    setup = time.perf_counter() - start
    with decoded(args.input) as (source, conversion):
        records = inputs(source) if source == args.input else spans(source, args.input.name)
        if args.output.suffix.lower() == ".jsonl":
            stats = measure(engine, records, args.output)
        else:
            with tempfile.TemporaryDirectory(dir=args.output.parent) as tmp:
                out = Path(tmp) / "text.jsonl"
                stats = measure(engine, records, out)
                publish(json.loads(out.read_text(encoding="utf-8")), args.output)
    stats["device"] = args.device
    stats["profile"] = args.profile
    if args.device == "metal-ane":
        stats["coreml"] = engine.ane.description()
    print(
        json.dumps(
            {
                **stats,
                "setup_s": setup,
                "ffmpeg_s": conversion,
                "total_s": time.perf_counter() - start,
            }
        )
    )


def replay(stream, source, args):
    start = time.perf_counter()
    events = []
    received = 0
    first_text_s = None
    update_ms = []
    with sf.SoundFile(source) as sound:
        if sound.samplerate != 16000 or sound.channels != 1 or sound.frames < 2560:
            raise ValueError("Use mono 16 kHz audio of at least 160 ms")
        for samples in sound.blocks(blocksize=320, dtype="float32"):
            received += len(samples)
            push_start = time.perf_counter()
            updates = stream.push(samples[None, :])
            if updates:
                update_ms.append((time.perf_counter() - push_start) * 1000)
            events.extend((received / 16000, item[0]) for item in updates if item[0])
            if first_text_s is None and events:
                first_text_s = time.perf_counter() - start
        events.extend((received / 16000, item[0]) for item in stream.finish() if item[0])
        if first_text_s is None and events:
            first_text_s = time.perf_counter() - start
        if sound.frames != received:
            raise ValueError("Incomplete audio")
    stream.synchronize()
    text = "".join(piece for _, piece in events).strip()
    publish(
        {
            "file": args.input.name,
            "duration_s": received / 16000,
            "text": text,
            "emissions": events,
        },
        args.output,
    )
    wall = time.perf_counter() - start
    return {
        "audio_s": received / 16000,
        "sec": wall,
        "updates": stream.frames,
        "timed_update_pushes": len(update_ms),
        "update_p50_ms": statistics.median(update_ms) if update_ms else None,
        "update_p95_ms": sorted(update_ms)[math.ceil(0.95 * len(update_ms)) - 1]
        if update_ms
        else None,
        "emissions": len(events),
        "first_emission_audio_s": events[0][0] if events else None,
        "first_emission_wall_s": first_text_s,
        "x": received / 16000 / wall,
        "empty": not text,
    }


def stream_one(args):
    validate(args)
    if not args.input.is_file():
        raise ValueError("Streaming replay accepts one file")
    start = time.perf_counter()
    stream = stream_for(args.device, args.model)
    stream.reset()
    stream.synchronize()
    setup = time.perf_counter() - start
    with decoded(args.input) as (source, conversion):
        stats = replay(stream, source, args)
    stats["device"] = args.device
    if args.device == "metal-ane":
        stats["coreml"] = stream.model.ane.description()
    print(
        json.dumps(
            {
                **stats,
                "setup_s": setup,
                "ffmpeg_s": conversion,
                "total_s": time.perf_counter() - start,
            }
        )
    )
