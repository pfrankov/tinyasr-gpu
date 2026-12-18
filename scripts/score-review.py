"""Check the app's low-margin flags against word-aligned ASR errors on short clips."""

import argparse
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "native"))
from tinyasr_cuda.score import distance, norm, predictions


def visible_errors(ref, actual):
    """Backtrace Levenshtein alignment, preferring a diagonal on equal costs.

    >>> visible_errors(["new", "name"], ["new", "game"])
    [False, True]
    >>> visible_errors(["new"], ["a", "new"])
    [True, False]
    >>> visible_errors(["a", "name"], ["name"])
    [False]
    >>> visible_errors(["name"], [])
    []
    """
    n, m = len(ref), len(actual)
    if (n + 1) * (m + 1) > 1_000_000:
        raise ValueError("Use short, individually referenced clips for alignment")
    costs = [list(range(m + 1))]
    for i, expected in enumerate(ref, 1):
        last, row = costs[-1], [i]
        for j, word in enumerate(actual, 1):
            row.append(min(last[j] + 1, row[-1] + 1, last[j - 1] + (expected != word)))
        costs.append(row)
    flags = [False] * m
    while n or m:
        change = n and m and ref[n - 1] != actual[m - 1]
        if n and m and costs[n][m] == costs[n - 1][m - 1] + change:
            flags[m - 1] = change
            n -= 1
            m -= 1
        elif n and costs[n][m] == costs[n - 1][m] + 1:
            n -= 1  # Nothing to underline for a deletion.
        else:
            flags[m - 1] = True
            m -= 1
    return flags


def score(manifest, path, threshold):
    rows = [s.split("\t") for s in manifest.read_text(encoding="utf-8").splitlines()]
    refs = {row[1]: norm(row[3]) for row in rows}
    data = predictions(path)
    if len(refs) != len(rows) or set(refs) != set(data):
        raise ValueError("Supply one scored prediction per reference")
    if not math.isfinite(threshold) or threshold < 0:
        raise ValueError("Invalid review threshold")
    edits = emitted = errors = marked = caught = 0
    for name, result in data.items():
        pieces = [(w, s) for text, s in result["words"] for w in norm(text)]
        words = [w for w, _ in pieces]
        if words != norm(result["text"]):
            raise ValueError(f"Scored words differ from normalized transcript for {name}")
        edits += distance(refs[name], words)
        for (_, margin), error in zip(pieces, visible_errors(refs[name], words), strict=True):
            if not isinstance(margin, (float, int)) or not 0 <= margin <= 127 / 8:
                raise ValueError(f"Missing or invalid word score for {name}")
            emitted += 1
            errors += error
            if margin <= threshold:
                marked += 1
                caught += error
    total = sum(map(len, refs.values()))
    if not total:
        raise ValueError("Reference contains no words")
    return dict(files=len(data), reference_words=total, edits=edits, wer=100 * edits / total,
                emitted=emitted, visible_errors=errors, threshold=threshold, marked=marked,
                marked_errors=caught, precision=caught / marked if marked else None,
                recall=caught / errors if errors else None)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("references", type=Path)
    cli.add_argument("predictions", type=Path)
    cli.add_argument("--threshold", type=float, default=1.0)
    args = cli.parse_args()
    print(json.dumps(score(args.references, args.predictions, args.threshold)))
