"""Prepare Russian FLEURS clips and score native Apple M4 Pro Metal transcripts."""
import argparse
import csv
import hashlib
import io
import json
import struct
import subprocess
import sys
import tarfile
from collections import Counter
from pathlib import Path

from run import WEIGHTS, check

ROOT = Path(__file__).resolve().parents[2]
GPU = "Apple M4 Pro"
COUNT = 775
CONTROLS = json.loads(Path(__file__).with_name("metal-controls.json").read_text(encoding="utf-8"))


def sha(data):
    return hashlib.sha256(data).hexdigest()


def split():
    with (ROOT / "docs/optimization/inputs.csv").open(encoding="utf-8") as f:
        return next(r for r in csv.DictReader(f) if (r["locale"], r["split"]) == ("ru_ru", "test"))


def references(path):
    check(path, split()["references_sha256"])
    with path.open(encoding="utf-8") as f:
        pairs = sorted((row[1], row[3]) for row in csv.reader(f, delimiter="\t", quoting=csv.QUOTE_NONE))
    if len(pairs) != COUNT or len(dict(pairs)) != COUNT:
        raise ValueError("Expected 775 different filenames")
    return pairs


def clips(folder):
    digest = hashlib.sha256()
    paths = [folder / f"{i:03}.wav" for i in range(COUNT)]
    for path in paths:
        digest.update(path.read_bytes()[58:])
    if digest.hexdigest() != split()["mono_f32le_sha256"]:
        raise ValueError("FLEURS samples or clip order changed")
    return paths


def prepare(args):
    import numpy as np
    import soundfile as sf

    check(args.archive, split()["archive_sha256"])
    index = {name: i for i, (name, _) in enumerate(references(args.reference))}
    args.wav.mkdir()
    with tarfile.open(args.archive, "r|gz") as archive:
        for entry in archive:
            if not entry.isfile():
                continue
            i = index.pop(Path(entry.name).name)
            if entry.size > 4_000_000:
                raise ValueError("Unexpected clip size")
            with archive.extractfile(entry) as f:
                samples, rate = sf.read(io.BytesIO(f.read()), dtype="float32")
            if rate != 16000 or samples.ndim != 1 or not np.isfinite(samples).all():
                raise ValueError("Expected finite mono speech at 16 kHz")
            pcm = samples.astype("<f4", copy=False).tobytes()
            header = struct.pack("<4sI8sIHHIIHHH4sII4sI", b"RIFF", len(pcm) + 50, b"WAVEfmt ",
                                 18, 3, 1, rate, 4 * rate, 4, 32, 0, b"fact", 4, len(samples), b"data", len(pcm))
            (args.wav / f"{i:03}.wav").write_bytes(header + pcm)
    print(f"{len(clips(args.wav))} independent clips verified")


def recognize(args):
    check(args.checkpoint, WEIGHTS["tinyasr"])
    with args.output.open("xb") as f:
        # The engine resets per clip. The references are never passed to the recognizer.
        subprocess.run([args.exe, args.checkpoint, "ru", "tinyasr", "0", *clips(args.wav)], stdout=f, check=True)


def verify_control(model, data, log):
    # Only the three saved greedy runs belong to this comparison. Bind each log
    # to its engine and each input, time axis and transcript to the captured run.
    control = CONTROLS[model]
    engine = MODELS[model][2].removesuffix(".cpp")
    models = [line.split("loading model from ", 1)[1].strip("'").split("/")[-1]
              for line in log.splitlines() if "loading model from " in line]
    if (models != [control["checkpoint"]] or f"MTL0 ({GPU})" not in log
            or f"{engine}_backend_init_gpu: using MTL0 backend" not in log):
        raise ValueError("Unexpected model, engine or Metal device")
    ordered = [[row["file"], row["frames"], row["pcm"], row["text"]] for row in data]
    raw = json.dumps(ordered, separators=(",", ":"), ensure_ascii=False).encode()
    if sha(raw) != control["records_sha256"]:
        raise ValueError("These records do not match the captured Metal control")


def hypotheses(args, pairs):
    paths = clips(args.wav)
    data = [json.loads(line) for line in args.results.read_text(encoding="utf-8").splitlines()]
    if args.model == "tinyasr":
        meta = data.pop(0)
        if meta != dict(model="tinyasr", engine="WhisperServer", device=f"Metal · {GPU}", weights=WEIGHTS["tinyasr"], language="ru"):
            raise ValueError("Expected the native WhisperServer engine on Metal")
    else:
        log = args.results.with_suffix(".log").read_text(encoding="utf-8")
        verify_control(args.model, data, log)
    for (name, _), path, row in zip(pairs, paths, data, strict=True):
        audio = path.read_bytes()
        pcm = audio[58:]
        text = row["text"]
        if args.model == "tinyasr":
            if (row["run"], row["audio"], row["pcm"], row["transcript"], row["samples"]) != (
                0, sha(audio), sha(pcm), sha(text.encode()), len(pcm) // 4
            ):
                raise ValueError(f"Input or transcript mismatch at {name}")
        elif (row["file"], row["frames"], row["pcm"]) != (name, len(pcm) // 4, sha(pcm)):
            raise ValueError(f"Metal control input mismatch at {name}")
        yield text


MODELS = {
    "tinyasr": ("TinyASR", "File quality · beam 5", "WhisperServer"),
    "whisper-turbo": ("Whisper large-v3-turbo", "Q5_0 · ggerganov", "whisper.cpp"),
    "parakeet": ("Parakeet TDT v3", "0.6B · Q4_0", "parakeet.cpp"),
    "whisper-tiny": ("Whisper tiny", "Q5_1", "whisper.cpp"),
}


def score(args):
    from rapidfuzz.distance import Levenshtein

    sys.path.insert(0, str(ROOT / "native"))
    from tinyasr_cuda.score import norm, distance

    pairs = references(args.reference)
    rows = []
    for (name, ref), text in zip(pairs, hypotheses(args, pairs), strict=True):
        words, tokens = norm(ref), norm(text)
        ops = Counter(op.tag for op in Levenshtein.editops(words, tokens))
        if distance(words, tokens) != sum(ops.values()):
            raise ValueError(f"Edit counts disagree at {name}")
        rows.append((any(c.isdigit() for c in ref), len(words), ops, name + "\t" + " ".join(tokens)))

    model, config, engine = MODELS[args.model]
    weights = WEIGHTS["tinyasr"] if args.model == "tinyasr" else CONTROLS[args.model]["weights_sha256"]
    out = csv.writer(sys.stdout, lineterminator="\n")
    out.writerow("model,configuration,engine,gpu,dataset,units,reference_words,errors,substitutions,"
                 "deletions,insertions,wer_percent,weights_sha256,transcript_sha256".split(","))
    for dataset, digits in (("fleurs", None), ("no_digits", False), ("digits", True)):
        subset = [r for r in rows if digits is None or r[0] == digits]
        words = sum(r[1] for r in subset)
        ops = sum((r[2] for r in subset), Counter())
        edits = sum(ops.values())
        digest = sha("\n".join(r[3] for r in subset).encode())
        out.writerow([model, config, f"{engine} · Metal", GPU, dataset, len(subset), words, edits,
                      ops["replace"], ops["delete"], ops["insert"], f"{edits * 100 / words:.6f}", weights, digest])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(required=True)
    for name, fn, files in [
        ("prepare", prepare, ["archive", "reference", "wav"]),
        ("run", recognize, ["exe", "checkpoint", "wav", "output"]),
        ("score", score, ["reference", "wav", "results"]),
    ]:
        p = sub.add_parser(name)
        p.set_defaults(action=fn)
        if fn == score:
            p.add_argument("model", choices=MODELS)
        for key in files:
            p.add_argument(key, type=Path)
    args = parser.parse_args()
    args.action(args)


if __name__ == "__main__":
    main()
