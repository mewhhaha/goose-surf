"""Exercise the instruction gate without a PMU. Pass OUT to also run its DOM probes."""
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch
from subprocess import CompletedProcess

spec = importlib.util.spec_from_file_location("work", Path(__file__).resolve().parents[1] / "tools/count-script-work.py")
work = importlib.util.module_from_spec(spec)
spec.loader.exec_module(work)
OK = '{"id": 1, "result":{"result":{"value":"done"}}}\n'


class Work(unittest.TestCase):
    def test_more_work_with_unchanged_exits(self):
        order = []

        def run(cmd, **kwargs):
            self.assertEqual(cmd[:6], ["perf", "stat", "-x,", "-e", "instructions:u", "--"])
            script = json.loads(kwargs["input"].splitlines()[1])["params"]["expression"]
            n = int(re.search(r"run\((\d+)\); return 'done'", script)[1])
            candidate = cmd[-2] == "new/ks-engine"
            order.append((candidate, n))
            # Both builds stay in the fast loop. Startup differs, and one
            # anomalously cheap round must not hide the slower document read.
            cost = 100
            if candidate and "x = document" in script:
                cost = 80 if len(order) <= 4 else 120
            total = (70000 if candidate else 10000) + n * cost
            return CompletedProcess(cmd, 0, OK, f"{total},,instructions:u,9000,100.00,,\n")

        with tempfile.TemporaryDirectory() as tmp, patch.object(work.subprocess, "run", run), redirect_stdout(io.StringIO()):
            path = Path(tmp) / "raw.json"
            args = ["old", "new", "--times", "100", "--call", "x = document", "--call", "x = i",
                    "--repeat", "3", "--json", str(path), "--max-ratio"]
            self.assertEqual(work.main(args + ["1.1"]), 1)
            doc, control = json.loads(path.read_text())["results"]
            self.assertEqual(order[:8], [(False, 100), (False, 200), (True, 200), (True, 100),
                                        (True, 100), (True, 200), (False, 200), (False, 100)])
            self.assertEqual(doc["totals"][0], [[20000, 30000], [78000, 86000]])
            self.assertEqual(doc["paired_ratios"], [0.8, 1.2, 1.2])
            self.assertEqual(doc["ratio"], 1.2)
            self.assertEqual(control["ratio"], 1)
            self.assertEqual(work.main(args + ["1.2"]), 0)

    def test_bad_samples(self):
        valid = "200,,instructions:u,5000,100.00,,\n"
        for code, reply, stderr in [
            (0, OK, ""), (0, OK, "<not supported>,,instructions:u,0,0,,"),
            (0, OK, valid * 2), (0, OK, valid.replace("100.00", "90.00")),
            (1, OK, valid), (0, '{"id":1,"error":{}}', valid),
            (0, '{"id":1,"result":{"exceptionDetails":{}}}', valid), (0, "", valid),
        ]:
            with self.subTest(stderr=stderr, reply=reply), patch.object(
                    work.subprocess, "run", return_value=CompletedProcess([], code, reply, stderr)):
                with self.assertRaises(ValueError):
                    work.count(Path("out"), "x = document", 100)
        with patch.object(work, "count", side_effect=[1000, 900]), self.assertRaises(ValueError):
            work.measure([Path("out")], "x = i", 10, 1)

    def test_invalid_comparisons(self):
        for args in [["--only", "no such probe"], ["--times", "0"], ["--max-ratio", "1.1"],
                     ["a", "b", "--max-ratio", "nan"], ["a", "b", "--max-ratio", "1.1", "--repeat", "1"]]:
            with self.subTest(args=args), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as exc:
                work.main(args)
            self.assertEqual(exc.exception.code, 2)


if __name__ == "__main__":
    if len(sys.argv) == 2 and not sys.argv[1].startswith("-"):
        out = Path(sys.argv.pop())
        for call in work.DOM:
            work.run_engine(out, call, 1000, [])
        print(f"Evaluated {len(work.DOM)} DOM probes without perf")
    unittest.main()
