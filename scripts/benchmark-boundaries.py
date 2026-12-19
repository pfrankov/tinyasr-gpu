"""Join a FLEURS split without extra pauses, or score both Web SDK runs."""

import argparse
import csv
import hashlib
import json
import math
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "native"))
from tinyasr_cuda.download import digest
from tinyasr_cuda.score import norm


def references(path):
    rows = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        _, name, _, text, *_ = line.split("\t")
        if not re.fullmatch(r"[0-9]+\.wav", name) or name in rows:
            raise ValueError(f"Invalid or duplicate file name {name!r}")
        rows[name] = norm(text)
    if not rows or not all(rows.values()):
        raise ValueError("Missing references")
    return sorted(rows.items())


def inventory(path, count):
    manifest = Path(__file__).resolve().parents[1] / "docs/optimization/inputs.csv"
    checksum = digest(path)
    with manifest.open(encoding="utf-8", newline="") as file:
        for split in csv.DictReader(file):
            if split["references_sha256"] == checksum and int(split["clips"]) == count:
                return split
    raise ValueError("Reference digest or clip count does not match the published splits")


def measure_pcm(path, split):
    import soundfile as sf

    sha = hashlib.sha256()
    with sf.SoundFile(path) as source:
        if source.channels != 1 or source.samplerate != 16000 or source.subtype != "FLOAT":
            raise ValueError("Use the joined mono 16 kHz float WAV")
        frames = 0
        for block in source.blocks(blocksize=65536, dtype="float32"):
            sha.update(block.astype("<f4", copy=False).tobytes())
            frames += len(block)
        if frames != len(source) or not frames:
            raise ValueError("Incomplete audio")
    seconds = frames / 16000
    if split and (
        seconds != float(split["seconds"]) or sha.hexdigest() != split["mono_f32le_sha256"]
    ):
        raise ValueError("Joined PCM or duration differs from the published input")
    return seconds, sha.hexdigest()


def join(rows, audio, output, split):
    import soundfile as sf

    # A float WAV preserves the original low-amplitude speech. Never insert
    # silence, change levels, or carry the file names into the recognizer.
    with sf.SoundFile(output, "x", samplerate=16000, channels=1, subtype="FLOAT") as out:
        for name, _ in rows:
            with sf.SoundFile(audio / name) as src:
                if src.samplerate != 16000 or src.channels != 1 or not len(src):
                    raise ValueError(f"Invalid FLEURS input {name}")
                for pcm in src.blocks(blocksize=65536, dtype="float32"):
                    out.write(pcm)
    seconds, checksum = measure_pcm(output, split)
    print(len(rows), "clips,", seconds, "seconds, PCM SHA-256", checksum)


def around(positions):
    return {i for p in positions for i in range(p - 3, p + 3)}


def block_errors(ends, edits):
    """Count aligned edits per ten reference clips, including a final insertion."""
    import numpy as np

    span = ends[9::10]
    if not len(span) or span[-1] != ends[-1]:
        span = np.append(span, ends[-1])
    positions = [min(e.src_pos, ends[-1] - 1) for e in edits]
    counts = np.bincount(np.searchsorted(span, positions, side="right"), minlength=len(span))
    return counts, np.diff(np.insert(span, 0, 0))


def evaluate(rows, path):
    import numpy as np
    from rapidfuzz.distance import Levenshtein

    ref = [word for _, words in rows for word in words]
    ends = np.cumsum([len(words) for _, words in rows])
    joins = around(ends[:-1])
    hypothesis, splits = [], []
    stop = 0
    for segment in json.loads(path.read_text(encoding="utf-8")):
        if segment["start"] != stop or not math.isfinite(segment["end"]) or segment["end"] <= stop:
            raise ValueError("Discontinuous transcript")
        if stop:
            splits.append(len(hypothesis))
        hypothesis.extend(norm(segment["text"]))
        stop = segment["end"]
    if not hypothesis:
        raise ValueError("Empty transcript")
    cuts = around(splits)
    edits = Levenshtein.editops(ref, hypothesis)
    letters = "".join(ref)
    char_edits = Levenshtein.editops(letters, "".join(hypothesis))
    letter_ends = np.cumsum([len("".join(words)) for _, words in rows])
    # Use the same ten source clips for both rates, even if a cut moves.
    word_counts, word_sizes = block_errors(ends, edits)
    char_counts, char_sizes = block_errors(letter_ends, char_edits)
    metrics = {
        "seconds": stop,
        "cuts": len(splits),
        "words": len(ref),
        "word_errors": len(edits),
        "wer": 100 * len(edits) / len(ref),
        "characters": len(letters),
        "character_errors": len(char_edits),
        "cer": 100 * len(char_edits) / len(letters),
        "edit_counts": dict(Counter(e.tag for e in edits)),
        "near_cut": sum(e.dest_pos in cuts for e in edits),
        "near_join": sum(e.src_pos in joins for e in edits),
    }
    return (
        metrics,
        np.column_stack((word_counts, char_counts)),
        np.column_stack((word_sizes, char_sizes)),
    )


def compare(rows, directory, seconds):
    import numpy as np

    a, old, sizes = evaluate(rows, directory / "before.json")
    b, new, _ = evaluate(rows, directory / "after.json")
    if a["seconds"] != seconds or b["seconds"] != seconds:
        raise ValueError("Both transcripts must cover the entire input WAV")
    # Descriptive uncertainty for the fixed alignment, conditional on
    # this recording order. These blocks are not independent speakers.
    rng = np.random.default_rng(71)
    sample = rng.integers(0, len(sizes), size=(5000, len(sizes)))
    delta = 100 * (new - old)[sample].sum(axis=1) / sizes[sample].sum(axis=1)
    wer, cer = np.percentile(delta, [2.5, 97.5], axis=0).T.tolist()
    return {
        "before": a,
        "after": b,
        "wer_delta_pp": b["wer"] - a["wer"],
        "paired_block_interval_pp": wer,
        "cer_delta_pp": b["cer"] - a["cer"],
        "cer_block_interval_pp": cer,
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--verify", action="store_true", help="Require a published split and matching PCM"
    )
    p.add_argument("references", type=Path)
    tasks = p.add_subparsers(dest="mode", required=True)
    build = tasks.add_parser("join")
    build.add_argument("audio", type=Path)
    build.add_argument("output", type=Path)
    score = tasks.add_parser("score")
    score.add_argument("directory", type=Path)
    score.add_argument("wav", type=Path)
    args = p.parse_args()
    items = references(args.references)
    split = inventory(args.references, len(items)) if args.verify else None
    if args.mode == "join":
        join(items, args.audio, args.output, split)
    else:
        seconds, checksum = measure_pcm(args.wav, split)
        result = compare(items, args.directory, seconds)
        result["references_sha256"] = digest(args.references)
        result["mono_f32le_sha256"] = checksum
        result["clips"] = len(items)
        print(json.dumps(result))
