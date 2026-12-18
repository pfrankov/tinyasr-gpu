"""Check the app's review queue or raw score thresholds against word-aligned errors."""

import argparse
import json
import math
import sys
from difflib import SequenceMatcher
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


def isolated_words(ref, raw):
    """Yield single-word substitution probes as (cue index, reference).

    >>> list(isolated_words(["blue", "sky"], [["blew", 0.5], ["sky", 6]]))
    [(0, 'blue')]
    >>> list(isolated_words(["blue", "sky"], [["blew", 0], ["sea", 0]]))
    []
    >>> list(isolated_words(["blue"], [["blew", 2]]))
    []
    """
    pieces = [(w, i) for i, (text, _) in enumerate(raw) for w in norm(text)]
    if (len(pieces) + 1) * (len(ref) + 1) > 1_000_000:
        raise ValueError("Use short, individually referenced clips for alignment")
    for tag, a, b, c, d in SequenceMatcher(None, [w for w, _ in pieces], ref, autojunk=False).get_opcodes():
        if tag != "replace" or b - a != 1 or d - c != 1:
            continue
        i = pieces[a][1]
        text, margin = raw[i]
        if (margin <= 1 and min(len(text), len(ref[c])) >= 3 and text.isalpha()
                and ref[c].isalpha() and len(norm(text)) == 1):
            yield i, ref[c]


def score(manifest, path, threshold=None, *, choices=False):
    rows = [s.split("\t") for s in manifest.read_text(encoding="utf-8").splitlines()]
    refs = {row[1]: norm(row[3]) for row in rows}
    data = predictions(path)
    if len(refs) != len(rows) or set(refs) != set(data):
        raise ValueError("Supply one scored prediction per reference")
    if threshold is not None and (not math.isfinite(threshold) or threshold < 0):
        raise ValueError("Invalid review threshold")
    cases = []
    edits = emitted = errors = marked = caught = automatic = 0
    for name, result in data.items():
        raw = result["words"]
        if [w for text, _ in raw for w in norm(text)] != norm(result["text"]):
            raise ValueError(f"Scored words differ from normalized transcript for {name}")
        if choices:
            for i, expected in isolated_words(refs[name], raw):
                cases.append(dict(file=name, index=i, label=raw[i][0], margin=raw[i][1], expected=expected))
            continue
        queue = set(result["review"]) if threshold is None else set()
        changes = dict(result["automatic"]) if threshold is None else {}
        if (queue & changes.keys() or any(type(i) is not int or not 0 <= i < len(raw)
                                         for i in queue | changes.keys())):
            raise ValueError(f"Invalid review indices for {name}")
        automatic += len(changes)
        pieces = [(w, s, i in queue) for i, (text, s) in enumerate(raw)
                  for w in norm(changes.get(i, text))]
        words = [w for w, _, _ in pieces]
        edits += distance(refs[name], words)
        for (_, margin, review), error in zip(pieces, visible_errors(refs[name], words), strict=True):
            if not isinstance(margin, (float, int)) or not 0 <= margin <= 127 / 8:
                raise ValueError(f"Missing or invalid word score for {name}")
            emitted += 1
            errors += error
            selected = review if threshold is None else margin <= threshold
            if selected:
                marked += 1
                caught += error
    if choices:
        return cases
    total = sum(map(len, refs.values()))
    if not total:
        raise ValueError("Reference contains no words")
    return dict(files=len(data), reference_words=total, edits=edits, wer=100 * edits / total,
                emitted=emitted, visible_errors=errors, threshold=threshold, automatic=automatic, marked=marked,
                marked_errors=caught, precision=caught / marked if marked else None,
                recall=caught / errors if errors else None)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("references", type=Path)
    cli.add_argument("predictions", type=Path)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--threshold", type=float, help="Evaluate raw margins instead of the app queue")
    mode.add_argument("--choices", action="store_true", help="Select isolated errors for benchmark-choices.mjs")
    args = cli.parse_args()
    print(json.dumps(score(args.references, args.predictions, args.threshold, choices=args.choices)))
