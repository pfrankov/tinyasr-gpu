"""Backend selection, accelerator-specific limits and sampling boundaries."""

import unittest
from unittest.mock import patch

from tinyasr_cuda.apple import monitor
from tinyasr_cuda.backend import config_for, default_device, initialize
from tinyasr_cuda.cli import parser
from tinyasr_cuda.config import Config


class DeviceChecks(unittest.TestCase):
    def test_native_selection_and_no_fallback(self):
        for system, arch, expected, other in (
            ("Darwin", "arm64", "metal", "cuda"),
            ("Linux", "x86_64", "cuda", "metal"),
        ):
            with (
                patch("platform.system", return_value=system),
                patch("platform.machine", return_value=arch),
            ):
                self.assertEqual(default_device(), expected)
                with self.assertRaises(RuntimeError):
                    initialize(other)
        with self.assertRaises(ValueError):
            initialize("cpu")

    def test_unsupported_apple_runtime(self):
        with (
            patch("platform.system", return_value="Darwin"),
            patch("platform.machine", return_value="arm64"),
            patch("platform.mac_ver", return_value=("14.5", (), "")),
            self.assertRaisesRegex(RuntimeError, "macOS 15"),
        ):
            initialize("metal-ane")

    def test_device_presets_and_cli_override(self):
        self.assertEqual(config_for("cuda", {}), Config())
        for dev in ("metal", "metal-ane"):
            args = parser().parse_args(
                ["bench", "one.wav", "out", "--device", dev, "--workers", "2"]
            )
            self.assertEqual(
                config_for(args.device, vars(args)),
                Config(batch=8, seconds=128, decode=192, workers=2),
            )
        with self.assertRaises(ValueError):
            config_for("metal", {"batch": 0})

    def test_apple_gpu_counter(self):
        with patch("subprocess.run") as run:
            run.return_value.stdout = b'{"Device Utilization %" = 87, "Other"=0}'
            self.assertEqual(monitor._sample()[1], 87)
            for raw in (
                b"",
                b'"Device Utilization %"=101',
                b'"Device Utilization %"=33,"Device Utilization %"=1',
            ):
                run.return_value.stdout = raw
                with self.assertRaises(RuntimeError):
                    monitor._sample()
        runs = [{"started": 10, "sec": 1}, {"started": 13, "sec": 2}]
        metrics = monitor.summarize([(9, 100), (10.1, 50), (11, 70), (11.1, 100), (14.9, 90)], runs)
        self.assertEqual(metrics["samples"], 3)
        self.assertEqual(metrics["mean_busy_percent"], 70)
        self.assertIsNone(monitor.summarize([], runs)["mean_busy_percent"])
        with monitor.sampling(False) as samples:
            self.assertEqual(samples, [])
