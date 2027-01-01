#!/usr/bin/env python3
"""Compare Goose Surf with Chromium over 30 tasks and give one overall ratio.

docs/benchmarks.md says what is measured and why. The definition is fixed: TASKS
and the geometric mean don't change to suit a result.

  CHROMIUM=... COMP0=... KITESURF_TEST_DEPS=... python3 tools/bench-overall.py
  python3 tools/bench-overall.py --render | --check

KS_HOST, KS_ENGINE, KS_ASSETS and KS_REVISION name a build of another commit.

Both browsers run in the same session. Each block starts both, throws away a
warmup and alternates which goes first. A block only counts if the rest of the
machine was quiet while it ran, whatever its result. Finished blocks are kept in
out/overall.jsonl, so an interrupted run goes on where it stopped.
"""

import argparse
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import platform
import random
import re
import shutil
from statistics import geometric_mean, median, quantiles
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "docs/overall.json"
DOC = ROOT / "docs/benchmarks.md"
BLOCKS = Path(os.environ.get("BLOCKS", ROOT / "out/overall.jsonl")).resolve()
BROWSERS = ("goose", "chromium")

SCRIPTS = """script static resize dom app compute collation array collections
typedArrays typedInputs wasmValidation wasmDecode""".split()
CAPTURE = "paint mixed layers effects cards sparse separated masks children backdrop canvas".split()
PAGES = "load hydrate axe interact".split()
GROUPS = {
    "Pages and scripts": SCRIPTS,
    "Animation and capture": CAPTURE,
    "Startup": ["startup"],
    "comp0": ["tests"] + PAGES,
}
TASKS = [task for group in GROUPS.values() for task in group]
# Measured for the README, and not part of the overall ratio.
EXTRA = ["motion", "stream"]
GOAL = 0.5

LABELS = {
    "script": "Build 500 rows in JavaScript, update, capture", "static": "Parse 500 HTML rows, update, capture",
    "resize": "Resize the list 20 times, including load and PNG", "dom": "Replace 500 DOM rows five times",
    "app": "Filter and sort records, update DOM rows", "compute": "Prime sieve and record scoring",
    "collation": "Sort 400 labels with German phonebook collation",
    "array": "Write scattered indices in a ten-million-item array", "collections": "Update and query keyed collections",
    "typedArrays": "Map, filter and reduce 65,536 samples",
    "typedInputs": "Build five 16-bit views from a numeric array",
    "wasmValidation": "Validate 96 inputs, compile and call", "wasmDecode": "Set up and decode 262,144 signed deltas",
    "paint": "48 animated boxes", "mixed": "48 animated boxes with different sizes and radii",
    "layers": "Two moving cards with nested layers", "effects": "Blended cards, drop shadows and backdrop filters",
    "cards": "48 moving cards with labels", "sparse": "Two neighboring labeled cards",
    "separated": "Two labeled cards in opposite corners", "masks": "Animated cards with masks",
    "children": "Moving cards with changing children", "backdrop": "Moving cards with a backdrop filter",
    "canvas": "Move one bar on a canvas", "startup": "Launch to first PNG",
    "tests": "The browser test suite, start to end", "load": "Load a docs page",
    "hydrate": "Load a docs page until React has hydrated it", "axe": "Add axe-core and check an example",
    "interact": "Choose an option in a Select",
}


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def output(*args, **options):
    return subprocess.check_output(args, text=True, **options).strip()


def time_key(task):
    return "medianCaptureMs" if task in CAPTURE else "total"


# The rest of the machine


def cgroup():
    return Path("/sys/fs/cgroup") / Path("/proc/self/cgroup").read_text().split("::", 1)[1].strip().lstrip("/")


def busy_seconds():
    """CPU time of the whole machine, and of this run, in seconds."""
    ticks = [int(x) for x in Path("/proc/stat").read_text().split("\n", 1)[0].split()[1:9]]
    user, nice, system, _idle, _wait, irq, softirq, steal = ticks
    own = int(re.search(r"usage_usec (\d+)", (cgroup() / "cpu.stat").read_text())[1]) / 1e6
    return (user + nice + system + irq + softirq + steal) / os.sysconf("SC_CLK_TCK"), own


class Watch:
    """How many CPUs other programs kept busy while a block ran."""

    def __enter__(self):
        self.samples = []
        self.demoted = set()
        self.stop = threading.Event()
        self.start = self.last = (time.monotonic(), *busy_seconds())
        self.thread = threading.Thread(target=self.run)
        self.thread.start()
        return self

    def run(self):
        while not self.stop.wait(1):
            self.sample()

    def since(self, last):
        now = (time.monotonic(), *busy_seconds())
        seconds, busy, own = (a - b for a, b in zip(now, last))
        return max(0.0, busy - own) / seconds, now

    def sample(self):
        foreign, self.last = self.since(self.last)
        self.samples.append(foreign)
        for pid in (cgroup() / "cgroup.procs").read_text().split():
            try:
                if os.sched_getscheduler(int(pid)) != os.SCHED_OTHER:
                    self.demoted.add(Path(f"/proc/{pid}/comm").read_text().strip())
            except OSError:
                pass

    def __exit__(self, *_):
        self.stop.set()
        self.thread.join()
        self.mean, _ = self.since(self.start)
        self.peak = max(self.samples, default=self.mean)


def wait_until_quiet(limit, minutes):
    deadline = time.monotonic() + minutes * 60
    told = 0
    while True:
        with Watch() as watch:
            time.sleep(4)
        if watch.peak <= limit:
            return
        require(time.monotonic() < deadline, f"Other programs still keep {watch.mean:.1f} CPUs busy.")
        if time.monotonic() > told:
            print(f"  waiting, other programs keep {watch.mean:.1f} CPUs busy", flush=True)
            told = time.monotonic() + 300
        time.sleep(10)


# Measuring


def machine():
    cpu = Path("/proc/cpuinfo").read_text().split("model name", 1)[-1].splitlines()[0]
    cpu = re.sub(r" \d+-Core Processor$", "", cpu.partition(":")[2].strip())
    return f"{platform.system()} {platform.machine().replace('x86_64', 'x86-64')}, {cpu}, {os.cpu_count()} logical CPUs"


def plan(sessions, runs):
    """Every block of every session, in an order that differs between sessions."""
    for session in range(sessions):
        names = [name for name in TASKS if name not in PAGES] + ["pages"]
        random.Random(session).shuffle(names)
        for name in names + EXTRA:
            if name == "tests":
                # Half a minute or more each, so a noisy one costs only itself.
                for kind in BROWSERS[::-1] if session % 2 else BROWSERS:
                    yield session, name, kind, 1
            else:
                yield session, name, "stock", {"pages": 2, "stream": 2}.get(name, runs)


def run_block(node, name, target, count, session, env):
    env = dict(env, RUNS=str(count), ORDER=str(session))
    if name in ("pages", "tests"):
        command = [node, "tools/bench-comp0.mjs", name, target]
    else:
        command = [node, "tools/bench-browser.mjs", "stock", name]
    done = subprocess.run(command, env=env, cwd=ROOT, text=True, stdout=subprocess.PIPE, timeout=1800)
    if done.returncode:
        return None
    rows = {}
    for line in done.stdout.splitlines():
        row = json.loads(line)
        rows[row.pop("kind")] = row
    require(set(rows) == set(BROWSERS if target == "stock" else [target]), f"Missing results for {name}")
    return rows


def identify(env):
    # The last commit that changed the browser, rather than these tools.
    sources = ("build.sh", "src", "host", "fonts")
    dirty = output("git", "status", "--porcelain", "--", *sources, cwd=ROOT)
    here = output("git", "log", "-1", "--format=%h", "--", *sources, cwd=ROOT) + ("+local" if dirty else "")
    return {
        "revision": env.get("KS_REVISION") or here,
        "engine": sha256(Path(env["KS_ENGINE"]).read_bytes()).hexdigest(),
        "chromium": output(env["CHROMIUM"], "--version"),
        "comp0": output("git", "rev-parse", "--short", "HEAD", cwd=env["COMP0"]),
        "system": machine(),
    }


def measure(args):
    env = dict(os.environ, CPU_TIME="1", CAST_FRAMES="180")
    for name in ("CHROMIUM", "COMP0"):
        require(env.get(name), f"Set {name}.")
        env[name] = str(Path(env[name]).resolve(strict=True))
    for name, path in (("KS_HOST", "out/ks-serve"), ("KS_ENGINE", "out/ks-engine"), ("KS_ASSETS", "out/assets")):
        env[name] = str(Path(env.get(name) or ROOT / path).resolve(strict=True))
    # A group of its own tells the CPU time of this run from that of the others.
    if not os.environ.get("BENCH_OVERALL_SCOPE"):
        env["BENCH_OVERALL_SCOPE"] = "1"
        os.execvpe("systemd-run", ["systemd-run", "--user", "--scope", "--quiet", sys.executable, *sys.argv], env)
    os.sched_setscheduler(0, os.SCHED_OTHER, os.sched_param(0))
    if os.getpriority(os.PRIO_PROCESS, 0) != 0:
        os.setpriority(os.PRIO_PROCESS, 0, 0)

    identity = identify(env)
    kept = [json.loads(line) for line in BLOCKS.read_text().splitlines()] if BLOCKS.exists() else []
    if not kept:
        BLOCKS.write_text(json.dumps(identity | {"limit": args.limit}) + "\n")
    else:
        require(kept[0] == identity | {"limit": args.limit}, f"{BLOCKS} is from another build. Move it away.")
    finished = {(b["session"], b["name"], b["target"]) for b in kept[1:] if b["kept"]}

    with tempfile.TemporaryDirectory(prefix="bench-overall-") as tmp:
        # Programs such as ananicy-cpp give everything called `node` the lowest
        # priority, and browsers started by it inherit that if it comes in time.
        node = str(Path(tmp) / "bench-client")
        shutil.copy2(Path(shutil.which("node")).resolve(), node)
        for session, name, target, count in plan(args.sessions, args.runs):
            if (session, name, target) in finished or args.only and name not in args.only.split(","):
                continue
            failures = 0
            while True:
                wait_until_quiet(args.limit, args.wait)
                load = os.getloadavg()[0]
                start = time.monotonic()
                with Watch() as watch:
                    rows = run_block(node, name, target, count, session, env)
                require(not watch.demoted, f"Ran with a low priority: {', '.join(watch.demoted)}")
                failures += rows is None
                good = rows is not None and watch.mean <= args.limit and watch.peak <= 2 * args.limit
                block = {"session": session, "name": name, "target": target, "kept": good, "failed": rows is None,
                         "foreign": round(watch.mean, 2), "peak": round(watch.peak, 2), "load": round(load, 2),
                         "seconds": round(time.monotonic() - start, 1), "rows": rows if good else None}
                with BLOCKS.open("a") as file:
                    file.write(json.dumps(block) + "\n")
                print(f"session {session} {name} {target}: {block['seconds']} s, others used {watch.mean:.1f} CPUs"
                      + (", failed" if rows is None else "" if good else ", discarded"), flush=True)
                if good:
                    break
                require(failures < 3, f"{name} failed three times")


# Results


def collect():
    """Merge the kept blocks into one record per task and browser."""
    head, *blocks = [json.loads(line) for line in BLOCKS.read_text().splitlines()]
    kept = [b for b in blocks if b["kept"]]
    sessions = 1 + max(b["session"] for b in kept)
    workloads = {}
    for block in kept:
        for kind, record in block["rows"].items():
            if block["name"] == "pages":
                for slug, rows in record["data"].items():
                    for row in rows:
                        for task in PAGES:
                            if task in row:
                                add(workloads, task, kind, {"session": block["session"], "page": slug, "total": row[task]}
                                    | ({"inPage": row["axeInPage"], "passes": row["passes"],
                                        "violations": row["violations"]} if task == "axe" else {}))
            elif block["name"] == "tests":
                add(workloads, "tests", kind, {"session": block["session"], "total": record["total"],
                                               "passed": record["passed"], "failed": record["failed"]})
                names = workloads["tests"]["browsers"][kind].setdefault("failures", {})
                for name, (status, _ms) in record["results"].items():
                    if status != "passed":
                        names[name] = names.get(name, 0) + 1
            else:
                for row in record["data"]:
                    add(workloads, block["name"], kind, {"session": block["session"]} | row)
    for group in workloads.values():
        for record in group["browsers"].values():
            rows = record["data"]
            record["runs"] = len(rows)
            record["median"] = {key: median(r[key] for r in rows) for key, value in rows[0].items()
                                if key not in ("session", "page") and isinstance(value, (int, float))}
    return head | {
        "measured": time.strftime("%Y-%m-%d"),
        "sessions": sessions, "blocks": len(kept), "failed": sum(b["failed"] for b in blocks),
        "discarded": sum(not b["kept"] and not b["failed"] for b in blocks),
        "foreign": [min(b["foreign"] for b in kept), median(b["foreign"] for b in kept), max(b["foreign"] for b in kept)],
        "load": [min(b["load"] for b in kept), median(b["load"] for b in kept), max(b["load"] for b in kept)],
        "workloads": workloads,
    }


def add(workloads, task, kind, row):
    record = workloads.setdefault(task, {"browsers": {}})["browsers"].setdefault(kind, {"data": []})
    record["data"].append({k: round(v, 3) if isinstance(v, float) else v for k, v in row.items()})


def times(data, task, kind, session=None):
    """The time of a task. Docs pages count alike, however long each takes."""
    rows = [r for r in data["workloads"][task]["browsers"][kind]["data"] if session in (None, r["session"])]
    pages = {}
    for row in rows:
        pages.setdefault(row.get("page"), []).append(row[time_key(task)])
    return geometric_mean(median(values) for values in pages.values())


def spread(data, task, kind):
    """Half of the distance between the quartiles, in percent of the median."""
    rows = data["workloads"][task]["browsers"][kind]["data"]
    pages = {}
    for row in rows:
        pages.setdefault(row.get("page"), []).append(row[time_key(task)])
    parts = []
    for values in pages.values():
        low, mid, high = quantiles(values, method="inclusive") if len(values) > 1 else values * 3
        parts.append((high - low) / 2 / mid * 100)
    return median(parts)


def ratio(data, task, session=None):
    return times(data, task, "goose", session) / times(data, task, "chromium", session)


def scores(data, session=None):
    return means({task: ratio(data, task, session) for task in TASKS})


def means(ratios):
    groups = {name: geometric_mean(ratios[t] for t in tasks) for name, tasks in GROUPS.items()}
    return ratios, groups, geometric_mean(ratios.values())


def history(old, new):
    """The ratios of earlier builds, so that the starting point stays on record."""
    if old is None:
        return []
    last = {key: old[key] for key in ("revision", "chromium", "comp0", "system", "measured")}
    last["ratios"] = {task: round(value, 4) for task, value in scores(old)[0].items()}
    return [entry for entry in old.get("history", []) + [last] if entry["revision"] != new["revision"]]


def number(value):
    return f"{value:,.0f}" if value >= 1000 else f"{value:.1f}" if value >= 100 else f"{value:.2f}"


def render(data):
    ratios, groups, overall = scores(data)
    each = [scores(data, s) for s in range(data["sessions"])]
    version = re.search(r"[\d.]+$", data["chromium"])[0]
    tests = {kind: data["workloads"]["tests"]["browsers"][kind] for kind in BROWSERS}
    only = sorted(set(tests["goose"]["failures"]) - set(tests["chromium"]["failures"]))
    between = lambda values: f"{min(values):.2f}–{max(values):.2f}"
    lines = [
        f"**Goose Surf takes {overall:.2f} times as long as Chromium {version} overall** "
        f"({between([e[2] for e in each])} in {data['sessions']} sessions). The goal is {GOAL:.2f} or lower.",
        "",
        "| Group | Tasks | Goose Surf / Chromium | Sessions |",
        "| --- | ---: | ---: | ---: |",
    ]
    for name, tasks in GROUPS.items():
        lines.append(f"| {name} | {len(tasks)} | {groups[name]:.2f} | {between([e[1][name] for e in each])} |")
    lines.append(f"| **Overall** | {len(TASKS)} | **{overall:.2f}** | {between([e[2] for e in each])} |")
    if data.get("history"):
        lines += ["", "| Build | Measured | " + " | ".join(GROUPS) + " | Overall |", "| --- | --- |" + " ---: |" * (len(GROUPS) + 1)]
        for entry in data["history"]:
            _, parts, whole = means(entry["ratios"])
            lines.append(f"| `{entry['revision']}` | {entry['measured']} | "
                         + " | ".join(f"{parts[name]:.2f}" for name in GROUPS) + f" | {whole:.2f} |")
        lines.append(f"| `{data['revision']}` | {data['measured']} | "
                     + " | ".join(f"{groups[name]:.2f}" for name in GROUPS) + f" | **{overall:.2f}** |")
    for name, tasks in GROUPS.items():
        lines += ["", f"| {name} | Goose Surf (ms) | Chromium (ms) | Ratio | Sessions |", "| --- | ---: | ---: | ---: | ---: |"]
        for task in tasks:
            cells = [f"{number(times(data, task, kind))} ± {spread(data, task, kind):.0f}%" for kind in BROWSERS]
            lines.append(f"| {LABELS[task]} (`{task}`) | {cells[0]} | {cells[1]} | {ratios[task]:.2f} "
                         f"| {between([e[0][task] for e in each])} |")
    counts = {kind: (median(r["passed"] for r in tests[kind]["data"]), median(r["failed"] for r in tests[kind]["data"]))
              for kind in BROWSERS}
    lines += ["", f"comp0’s browser tests: {counts['goose'][0]:,.0f} pass and {counts['goose'][1]:.0f} fail in Goose Surf, "
              f"{counts['chromium'][0]:,.0f} pass and {counts['chromium'][1]:.0f} fail in Chromium. "
              + ("Every test that passes in Chromium passes in Goose Surf." if not only else
                 f"{len(only)} failed at least once in Goose Surf and never in Chromium, so the goal isn’t met whatever the times are:")]
    lines += [""] * bool(only) + [f"- `{name}`" for name in only]
    low, mid, high = data["foreign"]
    lines += ["", f"Goose Surf `{data['revision']}` and {data['chromium']} on {data['system']}, {data['measured']}, "
              f"with comp0 `{data['comp0']}`. The times are medians, ± half the distance between the quartiles. "
              f"Other programs kept {mid:.1f} CPUs busy ({low:.1f}–{high:.1f}) during the {data['blocks']} blocks that count. "
              f"{data['discarded']} more were discarded because that was over {data['limit']:g}."]
    return "\n".join(lines)


def replace_block(text, body):
    start, end = "<!-- benchmarks:overall -->", "<!-- /benchmarks:overall -->"
    require(text.count(start) == text.count(end) == 1, "Missing or duplicated markers for the overall result")
    before, rest = text.split(start)
    return before + start + "\n\n" + body + "\n\n" + end + rest.split(end)[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="check that the docs match the recorded data")
    mode.add_argument("--render", action="store_true", help="write the docs from the recorded data")
    mode.add_argument("--collect", action="store_true", help="take over the finished blocks without running more")
    parser.add_argument("--sessions", type=int, default=4)
    parser.add_argument("--runs", type=int, default=6, help="trials of a task in a session")
    parser.add_argument("--limit", type=float, default=2.5, help="CPUs other programs may keep busy")
    parser.add_argument("--wait", type=float, default=720, help="minutes to wait for a quiet machine")
    parser.add_argument("--only", help="blocks to run, separated by commas")
    args = parser.parse_args()
    if args.check or args.render:
        data = json.loads(DATA.read_text())
    else:
        if not args.collect:
            measure(args)
            if args.only:
                return
        data = collect()
        data["history"] = history(json.loads(DATA.read_text()) if DATA.exists() else None, data)
        text = json.dumps(data, indent=1, ensure_ascii=False)
        # One trial on a line, so changes are readable in Git.
        DATA.write_text(re.sub(r"\{[^{}\[\]]*\}", lambda m: json.dumps(json.loads(m[0])), text) + "\n")
    text = DOC.read_text()
    new = replace_block(text, render(data))
    if args.check:
        require(new == text, "docs/benchmarks.md is out of date. Run with --render.")
    elif new != text:
        DOC.write_text(new)
    print(f"Overall: {scores(data)[2]:.3f}")


if __name__ == "__main__":
    main()
