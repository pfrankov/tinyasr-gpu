"""Reproduce the two Russian corpora from pinned, SHA-256 checked public archives."""

import hashlib
import json
import re
import shutil
import tarfile
import tempfile
from pathlib import Path

import soundfile as sf

from .download import Artifact, digest
from .input_audio import SR, inputs, load_pcm

BAL = "96a1abc07caf80703e4dc0578aadb4e43811398d"
FL = "70bb2e84b976b7e960aa89f1c648e09c59f894dd"
BASE = "https://huggingface.co/datasets/"
RUSSIAN = f"{BASE}google/fleurs/resolve/{FL}/data/ru_ru/"
LONG = f"{BASE}lab260/Balalaika-longform/resolve/{BAL}/data/test/"
SOURCES = {
    "test-00000.tar": Artifact(
        LONG + "test-00000.tar",
        992860160,
        "f0549cb635d2bdabf22d221f234c7d971eecf67d2055d611e5f4fa89945390c8",
    ),
    "test-00001.tar": Artifact(
        LONG + "test-00001.tar",
        126607360,
        "279240fa238a8c40b2c9506b527abe018091e21f5f888f14f8d400e96fd17e38",
    ),
    "test.tar.gz": Artifact(
        RUSSIAN + "audio/test.tar.gz",
        433142634,
        "8a0d6a0d23c3421f50c575bcf65d875cd19dadae2f7cabb415024f81b65178b1",
    ),
    "test.tsv": Artifact(
        RUSSIAN + "test.tsv",
        735258,
        "cd54f261220f49afbb4c128633a737eca4a22f6c0a8233d3cc891478d06676e6",
    ),
    "dev.tar.gz": Artifact(
        RUSSIAN + "audio/dev.tar.gz",
        187377526,
        "4dc533cd0f312f749bd6d0fe968f3183288d938e07ed97dc141d9f10570457f9",
    ),
    "dev.tsv": Artifact(
        RUSSIAN + "dev.tsv",
        316328,
        "25d9dc88a7533fc0f303354a8e6d3c8186c557229c9a0024487090a11226171e",
    ),
}
COUNTS = {"balalaika-wav": 193, "balalaika-flac": 193, "fleurs-test": 775, "fleurs-dev": 356}


def _get(name, cache, offline):
    path = cache / name
    if offline:
        SOURCES[name].verify(path)
        return path
    return SOURCES[name].get(path)


def _regular(tf, member, limit):
    if not member.isfile() or not 0 < member.size <= limit:
        raise ValueError(f"Unexpected member {member.name}")
    with tf.extractfile(member) as f:
        data = f.read(limit + 1)
    if len(data) != member.size:
        raise ValueError("Incomplete member")
    return data


def _fleurs(split, files, out):
    with tarfile.open(files[0], mode="r|gz") as tf:
        for member in tf:
            if member.isdir() and member.name == split:
                continue
            if not re.fullmatch(rf"{split}/[0-9]+\.wav", member.name):
                raise ValueError(f"Unexpected member {member.name}")
            path = out / "audio" / Path(member.name).name
            with path.open("xb") as f:
                f.write(_regular(tf, member, 4_000_000))
    shutil.copyfile(files[1], out / "references.tsv")


def _long_file(tf, entry, out, wav):
    meta = json.loads(_regular(tf, entry, 1_000_000))
    key = meta["key"]
    if (
        not re.fullmatch("[a-zA-Z0-9_-]+", key)
        or meta["split"] != "test"
        or entry.name != key + ".json"
    ):
        raise ValueError(f"Unexpected Balalaika item {entry.name}")
    audio = _regular(tf, tf.getmember(key + ".flac"), 64_000_000)
    if hashlib.sha256(audio).hexdigest() != meta["audio_sha256"]:
        raise ValueError(f"Audio hash mismatch for {key}")
    path = out / "audio" / (key + ".flac")
    with path.open("xb") as f:
        f.write(audio)
    (span,) = inputs(path)
    if (span.frames, span.rate) != (meta["num_frames"], meta["sample_rate"]):
        raise ValueError(f"Incorrect header for {key}")
    if wav:
        dest = path.with_suffix(".wav")
        sf.write(dest, load_pcm(span), SR, subtype="PCM_16")
        path.unlink()
        path = dest
    meta["prepared_file"] = path.name
    return meta


def _balalaika(files, out, wav):
    with (
        (out / "sources.jsonl").open("x", encoding="utf-8") as sources,
        (out / "references.tsv").open("x", encoding="utf-8") as refs,
    ):
        for path in files:
            with tarfile.open(path) as tf:
                for m in tf.getmembers():
                    if not m.name.endswith(".json"):
                        continue
                    meta = _long_file(tf, m, out, wav)
                    print(json.dumps(meta, ensure_ascii=False), file=sources)
                    samples = round(meta["num_frames"] / meta["sample_rate"] * SR)
                    print(
                        meta["key"],
                        meta["prepared_file"],
                        "",
                        " ".join(meta["text"].split()),
                        "",
                        samples,
                        sep="\t",
                        file=refs,
                    )


def manifest(root, name):
    rows = [
        line.split("\t")
        for line in (root / "references.tsv").read_text(encoding="utf-8").splitlines()
    ]
    refs = {row[1]: int(row[5]) for row in rows}
    spans = list(inputs(root / "audio"))
    if not (
        len(rows) == len(spans) == len(refs) == COUNTS[name]
        and set(refs) == {s.name for s in spans}
    ):
        raise ValueError(f"Unexpected file or reference count for {name}")
    files = []
    for s in spans:
        if abs(round(s.duration * SR) - refs[s.name]) > 1:
            raise ValueError(f"Duration mismatch for {s.name}")
        files.append({"file": s.name, "frames": s.frames, "rate": s.rate, "sha256": digest(s.path)})
    return {
        "dataset": name,
        "revision": FL if name.startswith("fleurs") else BAL,
        "references_sha256": digest(root / "references.tsv"),
        "seconds": sum(s.duration for s in spans),
        "files": files,
    }


def prepare(name, destination, cache, offline=False):
    """Use a fresh destination and publish it only after coverage checks."""
    if destination.exists():
        raise FileExistsError(destination)
    if name not in COUNTS:
        raise ValueError(f"Unknown corpus {name}")
    source, mode = name.split("-")
    names = (
        [mode + ".tar.gz", mode + ".tsv"]
        if source == "fleurs"
        else ["test-00000.tar", "test-00001.tar"]
    )
    files = [_get(f, cache, offline) for f in names]
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        out = Path(tmp) / "prepared"
        (out / "audio").mkdir(parents=True)
        if source == "fleurs":
            _fleurs(mode, files, out)
        else:
            _balalaika(files, out, mode == "wav")
        report = manifest(out, name)
        (out / "manifest.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        out.rename(destination)
    return report


def verify(root):
    current = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    if manifest(root, current["dataset"]) != current:
        raise ValueError("Audio or references changed after preparation")
    return current


def audio_digest(report):
    """A stable fingerprint over relative names, file lengths, rates and SHA-256."""
    blob = json.dumps(report["files"], sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()
