#!/usr/bin/env python3
"""Tests for tools/bench-overall.py and the inputs of the Speed comparison workflow."""

from contextlib import redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("bench_overall", ROOT / "tools/bench-overall.py")
bench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bench)

SAME = {"revision": "aaaaaaaa", "engine": "1", "host": "2"}
OTHER = {"revision": "bbbbbbbb", "engine": "3", "host": "4"}


def blocks(job, factor, paired=None, only=None, noisy=()):
    """The blocks of a job in which Chromium takes 100 ms and Surf `factor` times as long."""
    speeds = {"goose": factor, "chromium": 1}
    if paired is not None:
        speeds = {"baseline": factor * paired, **speeds}
    found = []
    for name, target, _count in bench.plan(job, set(only or bench.TASKS), 6, paired is not None):
        rows = {}
        for kind in speeds if target.startswith("stock") else [target]:
            time = 100 * speeds[kind]
            if name == "pages":
                # A page that is ten times as large must not count for more.
                rows[kind] = {"data": {page: [{task: time * size for task in bench.PAGES if task != "interact" or page == "select"}
                                              | {"passes": 3, "violations": 0}] * 2 for page, size in (("select", 1), ("chart", 10))}}
            elif name == "tests":
                failing = {"a > fails": ["failed", 1]} if kind == "goose" else {}
                rows[kind] = {"total": time, "passed": 9, "failed": len(failing), "results": {"a > works": ["passed", 1], **failing}}
            else:
                rows[kind] = {"data": [{bench.time_key(name): time * step, "pss": 1} for step in (0.5, 1, 3)]}
        kept = name not in noisy
        found.append({"job": job, "name": name, "target": target, "kept": kept, "failed": False, "foreign": 0.1, "peak": 0.2,
                      "steal": 0.0, "load": 1.0, "seconds": 1, "rows": rows if kept else None})
    return found


class Results(unittest.TestCase):
    def collect(self, *jobs, builds=None):
        builds = builds or {"goose": SAME}
        with tempfile.TemporaryDirectory() as tmp:
            paths = []
            for index, job in enumerate(jobs):
                head = {"builds": builds, "chromium": "Chrome 1.2.3.4", "comp0": "c0", "system": f"CPU {index}", "limit": 0.5, "steal": 3}
                paths.append(Path(tmp) / f"{index}.jsonl")
                paths[-1].write_text("".join(json.dumps(line) + "\n" for line in [head, *job]))
            return bench.collect(paths)

    def test_ratio_of_every_job_and_their_median(self):
        data = self.collect(*(blocks(job, factor) for job, factor in enumerate((0.4, 0.9, 0.5))))
        found = bench.ratios(data, "goose", "chromium")
        for name in [*bench.TASKS, *bench.GROUPS, "all", "rest"]:
            self.assertEqual([round(x, 6) for x in found[name]], [0.4, 0.9, 0.5], name)
        text = bench.summary(data)
        self.assertIn("takes 0.50 times as long as Chromium 1.2.3.4 overall** (0.40–0.90 in 3 jobs)", text)
        self.assertIn("This is a trial with 3 jobs", text)
        self.assertEqual(text.count("| CPU "), 3)

    def test_overall_is_a_geometric_mean_of_tasks_that_count_alike(self):
        self.assertEqual(len(bench.TASKS), 30)
        slow = blocks(0, 1)
        for block in slow:
            if block["name"] == "dom":
                for row in block["rows"]["goose"]["data"]:
                    row["total"] *= 2 ** 30
        found = bench.ratios(self.collect(slow), "goose", "chromium")
        self.assertAlmostEqual(found["all"][0], 2)
        self.assertAlmostEqual(found["rest"][0], 2 ** (30 / 19))

    def test_a_noisy_block_leaves_its_job_out_of_the_groups_it_is_in(self):
        data = self.collect(blocks(0, 0.5), blocks(1, 0.25, noisy=("dom",)))
        found = bench.ratios(data, "goose", "chromium")
        self.assertEqual(len(found["dom"]), 1)
        self.assertEqual(len(found["Pages and scripts"]), 1)
        self.assertEqual(len(found["Startup"]), 2)
        self.assertEqual(len(found["all"]), 1)
        self.assertEqual([job["discarded"] for job in data["jobs"]], [0, 1])
        self.assertIn("No block counted for dom in job 1.", bench.summary(data))

    def test_changes_within_the_noise_are_no_gain(self):
        noise = self.collect(*(blocks(job, 0.5, paired) for job, paired in enumerate((1.02, 0.95, 1))),
                             builds={"goose": SAME, "baseline": SAME})
        floors = bench.noise_floor(noise)
        self.assertAlmostEqual(floors["dom"], 100 / 0.95 - 100)
        self.assertIn("the last column is the noise", bench.summary(noise))
        self.assertIn("| +0% (-2 to +5) |", bench.summary(noise))
        self.assertIn("| `dom` | 5.3% |", bench.noise_table(noise))
        self.assertEqual({line.count("|") for line in bench.noise_table(noise).split("\n\n")[0].split("\n")}, {7})
        builds = {"goose": SAME, "baseline": OTHER}
        # Nor is less than 2%, however alike the two copies were.
        self.assertIn("| -1%, noise |", bench.summary(self.collect(blocks(0, 0.5, 1.01), builds=builds), dict.fromkeys(floors, 0)))
        small = bench.summary(self.collect(blocks(0, 0.5, 1.03), builds=builds), floors)
        self.assertIn("| -3%, noise |", small)
        self.assertNotIn("faster", small)
        large = bench.summary(self.collect(blocks(0, 0.5, 2), builds=builds), floors)
        self.assertIn("| **-50%**, faster |", large)
        self.assertIn("| **+100%**, slower |", bench.summary(self.collect(blocks(0, 0.5, 0.5), builds=builds), floors))
        with self.assertRaises(SystemExit):
            bench.noise_floor(self.collect(blocks(0, 0.5, 2), builds=builds))

    def test_tests_that_fail_only_in_surf(self):
        text = bench.summary(self.collect(blocks(0, 0.5)))
        self.assertIn("| Goose Surf `aaaaaaaa` | 9 | 1 |", text)
        self.assertIn("1 failed in Goose Surf and never in Chromium", text)
        self.assertIn("- `a > fails` (1 of 1 jobs)", text)

    def test_different_builds_are_not_combined(self):
        with tempfile.TemporaryDirectory() as tmp:
            for index, build in enumerate((SAME, OTHER)):
                head = {"builds": {"goose": build}, "chromium": "C 1", "comp0": None, "system": "x", "limit": 1, "steal": 3}
                (Path(tmp) / f"{index}").write_text("".join(json.dumps(line) + "\n" for line in [head, *blocks(index, 1, only=["dom"])]))
            with self.assertRaises(SystemExit):
                bench.collect([Path(tmp) / "0", Path(tmp) / "1"])

    def test_one_group_has_no_overall_ratio(self):
        text = bench.summary(self.collect(blocks(0, 0.5, only=bench.CAPTURE)))
        self.assertIn("Animation and capture (11)", text)
        self.assertNotIn("Overall", text)
        self.assertNotIn("comp0’s browser tests", text)


class Order(unittest.TestCase):
    def test_every_job_has_every_task_in_its_own_order(self):
        for paired in (False, True):
            plans = [[(n, t) for n, t, _ in bench.plan(job, set(bench.TASKS), 6, paired)] for job in range(6)]
            self.assertEqual(len({tuple(p) for p in plans}), 6)
            self.assertEqual({frozenset(p) for p in plans}, {frozenset(plans[0])})
            # Each browser goes first equally often in the suite, which runs them one after another.
            firsts = [next(t for n, t in p if n == "tests") for p in plans]
            self.assertEqual({firsts.count(kind) for kind in bench.kinds(paired)}, {6 // len(bench.kinds(paired))})


class Workflow(unittest.TestCase):
    def setUp(self):
        self.text = (ROOT / ".github/workflows/speed-comparison.yml").read_text()

    def test_only_starts_by_hand_and_pins_what_it_runs(self):
        triggers = re.search(r"^on:\n((?:  .*\n|\n)+)", self.text, re.M)[1]
        self.assertEqual(re.findall(r"^  (\w+):", triggers, re.M), ["workflow_dispatch"])
        self.assertIn("\npermissions:\n  contents: read\n", self.text)
        self.assertNotIn("secrets.", self.text)
        for action in re.findall(r"uses: (\S+)", self.text):
            self.assertRegex(action, r"@[0-9a-f]{40}$")
        # Nothing from outside is pasted into a shell.
        for script in re.findall(r"run: \|\n((?:          .*\n|\n)+)", self.text):
            self.assertNotIn("${{", script)

    def test_inputs(self):
        script = re.search(r"id: plan\n(?: .*\n)*? +run: \|\n((?:          .*\n)+)", self.text)[1]
        script = re.sub(r"^ {10}", "", script, flags=re.M)
        with tempfile.TemporaryDirectory() as tmp:
            git = lambda *args: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args], cwd=tmp,
                                               check=True, capture_output=True, text=True).stdout.strip()
            git("init", "-q")
            git("commit", "-q", "--allow-empty", "-m", "one")
            one = git("rev-parse", "HEAD")
            git("commit", "-q", "--allow-empty", "-m", "two")
            two = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", one)
            git("tag", "v1", two)

            def plan(**inputs):
                out = Path(tmp) / "output"
                out.write_text("")
                env = {"PATH": "/usr/bin:/bin", "GITHUB_OUTPUT": str(out), "REF": "main", "AGAINST": "", "GROUP": "all", "REPEATS": "5"}
                done = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script], cwd=tmp,
                                      env=env | inputs, capture_output=True, text=True)
                return dict(line.split("=", 1) for line in out.read_text().splitlines()) if done.returncode == 0 else None

            self.assertEqual(plan(), {"ref": one, "against": "", "group": "all", "commits": json.dumps([one]), "jobs": "[0,1,2,3,4]"})
            self.assertEqual(json.loads(plan(AGAINST="v1")["commits"]), sorted([one, two]))
            self.assertEqual(json.loads(plan(AGAINST=one[:10])["commits"]), [one])
            for bad in ({"REF": ""}, {"REF": "--all"}, {"REF": "nope"}, {"REF": "main;id"}, {"REF": "$(id)"}, {"REF": "main\nref=x"},
                        {"REF": "HEAD~1"}, {"REF": "a..b"}, {"AGAINST": "nope"}, {"GROUP": "everything"}, {"REPEATS": "0"},
                        {"REPEATS": "13"}, {"REPEATS": "5]"}, {"REPEATS": ""}):
                self.assertIsNone(plan(**bad), bad)


if __name__ == "__main__":
    unittest.main()
