import unittest

from tinyasr_cuda.monitor import _Process, _process_stats, sampling, summarize


class MonitorChecks(unittest.TestCase):
    def test_slices(self):
        times = [{"started": 10, "sec": 2}, {"started": 20, "sec": 0.5}]
        actual = summarize(
            [
                (9, 0, 66, 300, 800, 0),
                (11, 80, 54, 200, 600, 0),
                (14, 10, 75, 400, 900, 0),
                (20.2, 90, 58, 250, 650, 1),
            ],
            times,
        )
        self.assertEqual(actual["samples"], 2)
        self.assertEqual(actual["mean_busy_percent"], 85)
        self.assertEqual(actual["mean_power_w"], 225)
        self.assertEqual(actual["peak_temperature_c"], 58)
        self.assertEqual(actual["peak_process_mib"], 650)
        self.assertEqual(actual["concurrent_compute_processes"], 1)

    def test_opt_out_and_short_runs(self):
        with sampling(False) as samples:
            self.assertEqual(samples, [])
        self.assertEqual(summarize([], []), {"samples": 0})

    def test_namespace_missing_pid(self):
        apps = [_Process(7, 512 * 2**20, 0, 0), _Process(99, 1234, 0, 0)]
        self.assertEqual(_process_stats(apps, 7), (512, 1))
        self.assertEqual(_process_stats(apps[1:], 7), (None, None))
        self.assertEqual(_process_stats([_Process(7, 2**64 - 1, 0, 0)], 7), (None, 0))
        data = summarize(
            [(1, 100, 60, 200, 600, 0), (2, 10, 40, 120, None, None)], [{"started": 0, "sec": 3}]
        )
        self.assertIsNone(data["concurrent_compute_processes"])
