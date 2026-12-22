import tempfile
import unittest
from pathlib import Path

from reproduce import CASES, check_transcript, options, reference, score_digest
from tinyasr_cuda.benchmark import compare_initial
from tinyasr_cuda.download import digest


class ReferenceChecks(unittest.TestCase):
    def test_denominator_numerator_and_output_integrity(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "one.jsonl"
            path.write_text('{"text":"да"}\n', encoding="utf-8")
            fields = {
                "sha256": digest(path),
                "files": 1,
                "empty": 0,
                "parts": 1,
                "empty_parts": 0,
                "cycles": 1,
                "output": path.name,
                "audio_s": 5,
                "nonempty_audio_s": 5,
                "sec": 0.1,
                "x": 50,
            }
            check_transcript(path, fields, fields)
            for name, value in [("nonempty_audio_s", 6), ("audio_s", 6), ("sec", 0), ("x", 100)]:
                with self.assertRaises(ValueError):
                    check_transcript(path, {**fields, name: value}, fields)
            path.write_text('{"text":"нет"}\n', encoding="utf-8")
            with self.assertRaises(ValueError):
                check_transcript(path, fields, fields)

    def test_device_specific_references(self):
        for device in ("cuda", "metal", "metal-ane"):
            for case in CASES:
                with self.subTest(case=case, device=device):
                    ref = reference(device, case)
                    self.assertEqual(ref["device"], device)
                    flags = options(device, case)
                    self.assertEqual(flags[flags.index("--device") + 1], device)
                    self.assertEqual("--preload-pcm" in flags, case == "resident")
                    expected = 6 if device == "cuda" and case in ("wav", "resident") else 1
                    self.assertEqual(int(flags[flags.index("--cycles") + 1]), expected)
                    if case in ("wav", "resident"):
                        self.assertTrue(ref["all_parts_nonempty"])
                        self.assertTrue(ref["identical_measured_outputs"])
                    if device == "metal-ane":
                        self.assertGreater(ref["coreml"]["ne_preferred_convolutions"], 0)

    def test_control_records_pin_scores_without_publishing_run_metrics(self):
        for device, profile in (("cuda", "standard"), ("metal", "standard"),
                                ("metal-ane", "standard"), ("metal-ane", "fast"),
                                ("metal-ane", "full-rate")):
            for case in CASES:
                ref = reference(device, case, profile)
                self.assertEqual((ref["device"], ref["profile"]), (device, profile))
                self.assertRegex(ref["score_sha256"], r"^[a-f0-9]{64}$")
                self.assertFalse({"tool", "quality", "machine_reference_disagreement"} & ref.keys())
                for row in [ref["initial"], *ref["measured"]]:
                    self.assertFalse({"sec", "x", "started"} & row.keys())
                    self.assertRegex(row["sha256"], r"^[a-f0-9]{64}$")
        self.assertEqual(score_digest({"a": 0, "b": 1}), score_digest({"b": 1, "a": 0}))
        self.assertNotEqual(score_digest({"a": 0}), score_digest({"a": 1}))

    def test_strict_warmup_comparability(self):
        a = {"cycles": 1, "sha256": "one"}
        b = {"cycles": 1, "sha256": "two"}
        self.assertTrue(compare_initial(a, [a, a]))
        self.assertFalse(compare_initial(a, [b, b]))
        self.assertIsNone(compare_initial(a, [dict(b, cycles=2)]))
