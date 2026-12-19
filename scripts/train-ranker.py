# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.5", "wordfreq==3.1.1"]
# ///
"""Fit the four second-pass coefficients on scored training windows only."""

import json
import runpy
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))
from tinyasr_cuda.score import distance, norm

lexicon = runpy.run_path(str(ROOT / "scripts/build-rank-lexicons.py"))


def contains(bits, word):
    h = lexicon["fingerprint"](word)
    step = (h >> 16) | 1
    for _ in range(lexicon["PROBES"]):
        bit = h % (len(bits) * 8)
        if not bits[bit >> 3] & (1 << (bit & 7)):
            return 0
        h = (h + step) & 0xffffffff
    return 1


def cues(part):
    # Word offsets come from Intl.Segmenter and count UTF-16 units.
    data = part["text"].encode("utf-16-le")
    return [data[2*w["from"]:2*w["to"]].decode("utf-16-le").lower().replace("ё", "е")
            for w in part["words"]]


def examples(folder, lang):
    table = (ROOT / "ranking" / "tables" / (lang + ".bin")).read_bytes()[512:]
    lines = (folder / "references.tsv").read_text(encoding="utf-8").splitlines()
    refs = {row[1]: norm(row[3]) for row in (line.split("\t") for line in lines)}
    if len(lines) != len(refs):
        raise ValueError("Duplicate reference")
    with (folder / "paths.jsonl").open(encoding="utf-8") as stream:
        for line in stream:
            row = json.loads(line)
            ref = refs.pop(row["file"])
            parts = row["windows"]
            best = [norm(w["first" if w["kept"] else "main"]["text"]) for w in parts]
            base = distance(ref, [word for clip in best for word in clip])
            for j, window in enumerate(parts):
                if window["kept"]:
                    continue
                main = window["main"]
                left = cues(main)
                seen = {tuple(best[j])}
                for candidate in window["rivals"]:
                    labels = tuple(norm(candidate["text"]))
                    if labels in seen:
                        continue
                    seen.add(labels)
                    right = cues(candidate)
                    if len(right) != len(left) or candidate["gap"] >= 5:
                        continue
                    diff = [i for i, (x, y) in enumerate(zip(left, right)) if x != y]
                    if len(diff) != 1:
                        continue
                    i = diff[0]
                    a, b = left[i], right[i]
                    if min(len(a), len(b)) < 3 or not (a + b).isalpha():
                        continue
                    trial = best[:j] + [labels] + best[j+1:]
                    errors = distance(ref, [word for clip in trial for word in clip])
                    if errors == base:
                        continue
                    gain = contains(table, b) - contains(table, a)
                    margin = min(6, candidate["words"][i]["margin"]) - min(6, main["words"][i]["margin"])
                    yield [1, -candidate["gap"], gain, margin], int(errors < base)
    if refs:
        raise ValueError("Missing predictions")


def fit(items):
    x = np.array([features for features, _ in items], dtype=float)
    y = np.array([label for _, label in items], dtype=float)
    w = np.zeros(x.shape[1])
    # L2-regularized pairwise logistic regression with a bounded Newton solve.
    for _ in range(16):
        p = 1 / (1 + np.exp(-np.clip(x @ w, -40, 40)))
        h = (x.T * (p * (1-p))) @ x + 50 * np.eye(len(w))
        step = np.linalg.solve(h, x.T @ (p-y) + 50*w)
        w -= step
        if max(abs(step)) < 1e-8:
            break
    return w


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("Expected three FLEURS training directories in ru, en, uk order")
    pairs = [item for folder, lang in zip(sys.argv[1:], ("ru", "en", "uk"))
             for item in examples(Path(folder), lang)]
    print(json.dumps({"pairs": len(pairs), "coefficients": fit(pairs).round(4).tolist()}))
