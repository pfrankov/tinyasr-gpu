"""Assemble LibriSpeech test utterances by chapter for the browser batch runner."""

import argparse
import hashlib
import io
import json
import re
import tarfile
import tempfile
import wave
from pathlib import Path

import soundfile as sf

HASHES = {
    "test-clean": "39fde525e59672dc6d1551919b1478f724438a95aa55f874b576be21967e6c23",
    "test-other": "d09c181bba5cf717b3dee7d4d592af11a3ee3a09e08ae025c5506f6ebe961c29",
}
RATE = 16_000
GAP = bytes(2 * (RATE // 10))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def assemble(archive, target):
    split = archive.name.removesuffix(".tar.gz")
    if split not in HASHES or digest(archive) != HASHES[split]:
        raise ValueError("Expected a pinned LibriSpeech test archive")
    if target.exists():
        raise FileExistsError(target)
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        root = Path(temp)
        audio = root / "audio"
        audio.mkdir()
        # Store one utterance at a time. Chapter order inside the archive
        # is arbitrary and a whole split can contain hours of PCM.
        refs, clips = {}, {}
        with tarfile.open(archive, "r|gz") as bundle:
            for member in bundle:
                if not member.isfile():
                    continue
                name = Path(member.name).name
                if name.endswith(".trans.txt"):
                    for line in bundle.extractfile(member).read().decode().splitlines():
                        key, text = line.split(" ", 1)
                        if key in refs:
                            raise ValueError("Duplicate line")
                        refs[key] = text
                elif re.fullmatch(r"\d+-\d+-\d+\.flac", name):
                    key = name.removesuffix(".flac")
                    pcm, rate = sf.read(io.BytesIO(bundle.extractfile(member).read()), dtype="int16")
                    if rate != RATE or pcm.ndim != 1 or key in clips:
                        raise ValueError("Unexpected recording")
                    clips[key] = key.rsplit("-", 1)[0]
                    (root / key).write_bytes(pcm.astype("<i2", copy=False).tobytes())
        if not refs or refs.keys() != clips.keys():
            raise ValueError("Recording and transcript IDs must match")
        rows, files = [], []
        for chapter in sorted(set(clips.values())):
            keys = sorted(key for key in clips if clips[key] == chapter)
            path = audio / (chapter + ".wav")
            with wave.open(str(path), "wb") as out:
                out.setparams((1, 2, RATE, 0, "NONE", ""))
                for index, key in enumerate(keys):
                    if index:
                        out.writeframesraw(GAP)
                    raw = root / key
                    out.writeframesraw(raw.read_bytes())
                    raw.unlink()
                frames = out.getnframes()
            rows.append("\t".join([chapter, path.name, "", " ".join(refs[k] for k in keys), "", str(frames)]))
            files.append(dict(file=path.name, frames=frames, rate=RATE, sha256=digest(path)))
        ref = root / "references.tsv"
        ref.write_bytes(("\n".join(rows) + "\n").encode())
        info = dict(dataset="LibriSpeech-" + split, revision=HASHES[split], files=files,
                    seconds=sum(row["frames"] for row in files) / RATE, references_sha256=digest(ref))
        (root / "manifest.json").write_text(json.dumps(info) + "\n", encoding="utf-8")
        root.rename(target)
        print(split, len(clips), "utterances,", len(files), "chapters,", info["seconds"], "seconds")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive", type=Path)
    cli.add_argument("target", type=Path)
    args = cli.parse_args()
    assemble(args.archive, args.target)
