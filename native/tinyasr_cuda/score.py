"""Corpus-level edit distance, identical normalization and all references required."""

import json
import re
import unicodedata
from pathlib import Path

from .download import digest


def norm(text):
    text = unicodedata.normalize("NFKC", text).lower().replace("ё", "е")
    return re.findall(r"[^\W_]+", text, flags=re.UNICODE)


def distance(a, b):
    """Levenshtein distance via Myers' bit vectors with Python's variable-width ints."""
    if len(a) > len(b):
        a, b = b, a
    if not a:
        return len(b)
    matches = {}
    for i, element in enumerate(a):
        matches[element] = matches.get(element, 0) | 1 << i
    last = 1 << (len(a) - 1)
    pv, mv, edits = -1, 0, len(a)
    for symbol in b:
        eq = matches.get(symbol, 0)
        xv = eq | mv
        xh = (((eq & pv) + pv) ^ pv) | eq
        plus = mv | ~(xh | pv)
        minus = pv & xh
        edits += bool(plus & last) - bool(minus & last)
        plus = (plus << 1) | 1
        pv = (minus << 1) | ~(xv | plus)
        mv = plus & xv
    return edits


def predictions(path):
    data = {}
    with Path(path).open(encoding="utf-8") as stream:
        for line in stream:
            row = json.loads(line)
            name = row["file"]
            if name in data:
                raise ValueError(f"Duplicate {name}. Supply a single pass, e.g. initial.jsonl")
            if not isinstance(row["text"], str):
                raise TypeError(f"Missing transcript for {name}")
            data[name] = row
    if not data:
        raise ValueError("No transcripts")
    return data


def _metrics(refs, hyps):
    if set(refs) != set(hyps):
        raise ValueError("A single prediction is required for every reference file")
    a = {k: norm(v) for k, v in refs.items()}
    b = {k: norm(v["text"]) for k, v in hyps.items()}
    words = sum(map(len, a.values()))
    chars = sum(len("".join(v)) for v in a.values())
    if not words:
        raise ValueError("Reference contains no words")
    ew = sum(distance(v, b[n]) for n, v in a.items())
    ec = sum(distance("".join(v), "".join(b[n])) for n, v in a.items())
    return {
        "files": len(b),
        "empty": sum(not x for x in b.values()),
        "words": words,
        "word_errors": ew,
        "wer": ew / words * 100,
        "chars": chars,
        "char_errors": ec,
        "cer": ec / chars * 100,
        "exact_texts": sum(refs[k] == hyps[k]["text"] for k in refs),
        "exact_normalized": sum(a[k] == b[k] for k in a),
    }


def score(manifest, path):
    rows = [r.split("\t") for r in Path(manifest).read_text(encoding="utf-8").splitlines()]
    refs = {r[1]: r[3] for r in rows}
    if len(refs) != len(rows):
        raise ValueError("Duplicate reference")
    return {**_metrics(refs, predictions(path)), "sha256": digest(Path(path))}


def compare(baseline, path):
    old = predictions(baseline)
    new = predictions(path)
    if any(n not in new or r["duration_s"] != new[n]["duration_s"] for n, r in old.items()):
        raise ValueError("Durations or names differ")
    r = _metrics({k: v["text"] for k, v in old.items()}, new)
    return {
        "files": r["files"],
        "exact_texts": r["exact_texts"],
        "exact_normalized": r["exact_normalized"],
        "words": r["words"],
        "edits": r["word_errors"],
        "changed_word_percent": r["wer"],
        "empty": r["empty"],
        "baseline_sha256": digest(Path(baseline)),
        "sha256": digest(Path(path)),
    }
