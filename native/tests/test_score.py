import json
import random
import tempfile
import unittest
from pathlib import Path

from tinyasr_cuda.score import compare, distance, norm, score


def reference(a, b):
    v = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        diagonal, v[0] = v[0], i
        for j, y in enumerate(b, 1):
            old = v[j]
            v[j] = min(v[j - 1] + 1, old + 1, diagonal + (x != y))
            diagonal = old
    return v[-1]


class QualityChecks(unittest.TestCase):
    def test_distance(self):
        r = random.Random(292)
        for _ in range(120):
            a, b = [r.choices(list("абвгдё"), k=r.randrange(128)) for _ in range(2)]
            self.assertEqual(distance(a, b), reference(a, b))
        self.assertEqual(distance("", ""), 0)
        self.assertEqual(distance(["один", "два"], []), 2)
        self.assertEqual(norm("Ёж_и МЁД, ХХI!"), ["еж", "и", "мед", "ххi"])

    def test_score_requires_all_recordings(self):
        with tempfile.TemporaryDirectory() as root:
            ref = Path(root) / "references.tsv"
            ref.write_text("0\ta.wav\t\tМой ёж\n1\tb.wav\t\tпривет\n")
            p = Path(root) / "one.jsonl"
            lines = [
                json.dumps({"file": name, "text": text, "duration_s": 1.5}) + "\n"
                for name, text in [("b.wav", ""), ("a.wav", "мой еж!")]
            ]
            p.write_text("".join(lines))
            result = score(ref, p)
            self.assertEqual(
                (result["files"], result["words"], result["word_errors"], result["empty"]),
                (2, 3, 1, 1),
            )
            self.assertEqual(compare(p, p)["edits"], 0)
            for data in ("", lines[0], lines[0] + lines[0], "".join(lines * 2)):
                p.write_text(data)
                with self.assertRaises(ValueError):
                    score(ref, p)
