#!/usr/bin/env python3
"""Compare Goose Surf with Chromium over 30 tasks and give one overall ratio.

docs/benchmarks.md says what is measured and why. The definition is fixed: TASKS
and the geometric mean don't change to suit a result.

  CHROMIUM=... COMP0=... KITESURF_TEST_DEPS=... python3 tools/bench-overall.py measure [--jobs 4]
  python3 tools/bench-overall.py collect out/overall.jsonl ... -o out/result.json
  python3 tools/bench-overall.py summary out/result.json
  python3 tools/bench-overall.py record out/result.json [--as noise|NAME]
  python3 tools/bench-overall.py render | check

KS_HOST, KS_ENGINE, KS_ASSETS and KS_REVISION name the build to measure. BASE_HOST,
BASE_ENGINE, BASE_ASSETS and BASE_REVISION name a second one, which then takes its
turn among the others in every block. .github/workflows/speed-comparison.yml does
all this on hosted runners.

A job measures every task once, in an order of its own. Each block of trials starts
all browsers, throws away a warmup and rotates which goes first. It only counts if
the rest of the machine was quiet while it ran, whatever its result. Times are only
ever divided within a job. What is reported is the median of the jobs' ratios.
Finished blocks are kept in out/overall.jsonl, so an interrupted run goes on.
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
# The averages over more than one group. Only the first is the overall ratio. The
# second is there because the captures are so far ahead that they hide the others.
AVERAGES = {"all": TASKS, "rest": [task for task in TASKS if task not in CAPTURE]}
# What `--group` calls them.
SHORT = {"pages": "Pages and scripts", "capture": "Animation and capture", "startup": "Startup", "comp0": "comp0"}
GOAL = 0.5
# Five jobs of one build against itself can't show that a smaller difference means something.
LEAST_NOISE = 2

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
    """CPU time of the whole machine and of this run, and what the hypervisor kept for others, in seconds."""
    ticks = [int(x) for x in Path("/proc/stat").read_text().split("\n", 1)[0].split()[1:9]]
    user, nice, system, _idle, _wait, irq, softirq, steal = ticks
    own = int(re.search(r"usage_usec (\d+)", (cgroup() / "cpu.stat").read_text())[1]) / 1e6
    hertz = os.sysconf("SC_CLK_TCK")
    return (user + nice + system + irq + softirq) / hertz, own, steal / hertz


class Watch:
    """How many CPUs other programs kept busy while a block ran, and what share was stolen."""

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
        seconds, busy, own, steal = (a - b for a, b in zip(now, last))
        return max(0.0, busy - own) / seconds, steal / seconds / os.cpu_count() * 100, now

    def sample(self):
        foreign, _, self.last = self.since(self.last)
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
        self.mean, self.steal, _ = self.since(self.start)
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
    info = Path("/proc/cpuinfo").read_text().split("model name", 1)[-1].splitlines()[0]
    cpu = re.sub(r" \d+-Core Processor$", "", info.partition(":")[2].strip())
    return f"{platform.system()} {platform.machine().replace('x86_64', 'x86-64')}, {cpu}, {os.cpu_count()} logical CPUs"


def kinds(paired):
    return ("baseline", *BROWSERS) if paired else BROWSERS


def plan(job, tasks, runs, paired):
    """Every block of a job, in an order that differs between jobs."""
    names = [name for name in TASKS if name in tasks and name not in PAGES] + ["pages"] * bool(tasks & set(PAGES))
    random.Random(job).shuffle(names)
    for name in names:
        if name == "tests":
            # A minute or more each, so a noisy one costs only itself.
            turn = job % len(kinds(paired))
            for kind in kinds(paired)[turn:] + kinds(paired)[:turn]:
                yield name, kind, 1
        else:
            yield name, "stock-paired" if paired else "stock", 2 if name == "pages" else runs


def run_block(node, name, target, count, job, env):
    env = dict(env, RUNS=str(count), ORDER=str(job))
    if name in ("pages", "tests"):
        command = [node, "tools/bench-comp0.mjs", name, target]
    else:
        command = [node, "tools/bench-browser.mjs", target, name]
    done = subprocess.run(command, env=env, cwd=ROOT, text=True, stdout=subprocess.PIPE, timeout=3000)
    if done.returncode:
        return None
    rows = {}
    for line in done.stdout.splitlines():
        row = json.loads(line)
        rows[row.pop("kind")] = row
    wanted = {"stock": kinds(False), "stock-paired": kinds(True)}.get(target, (target,))
    require(set(rows) == set(wanted), f"Missing results for {name}")
    return rows


def identify(env, paired):
    # The last commit that changed the browser, rather than these tools.
    sources = ("build.sh", "src", "host", "fonts")
    dirty = output("git", "status", "--porcelain", "--", *sources, cwd=ROOT)
    here = output("git", "log", "-1", "--format=%h", "--", *sources, cwd=ROOT) + ("+local" if dirty else "")
    digest = lambda name: sha256(Path(env[name]).read_bytes()).hexdigest()
    builds = {"goose": {"revision": env.get("KS_REVISION") or here, "engine": digest("KS_ENGINE"), "host": digest("KS_HOST")}}
    if paired:
        builds["baseline"] = {"revision": env["BASE_REVISION"], "engine": digest("BASE_ENGINE"), "host": digest("BASE_HOST")}
    return {
        "builds": builds,
        "chromium": output(env["CHROMIUM"], "--version"),
        "comp0": output("git", "rev-parse", "--short", "HEAD", cwd=env["COMP0"]) if env.get("COMP0") else None,
        "system": machine(),
    }


def enter_scope(env):
    """Start again in a control group, which tells the CPU time of this run from that of the others."""
    env["BENCH_OVERALL_SCOPE"] = "1"
    command = ["systemd-run", "--user", "--scope", "--quiet"]
    if env.get("GITHUB_ACTIONS"):
        # Hosted runners have no service manager for their user.
        command = ["sudo", "--preserve-env", "systemd-run", "--scope", "--quiet", f"--uid={os.getuid()}",
                   f"--gid={os.getgid()}", "/usr/bin/env", f"PATH={env['PATH']}", f"HOME={env['HOME']}"]
    os.execvpe(command[0], [*command, sys.executable, *sys.argv], env)


def measure(args):
    env = dict(os.environ, CPU_TIME="1")
    if not env.get("BENCH_OVERALL_SCOPE"):
        enter_scope(env)
    tasks = set(TASKS if args.group == "all" else GROUPS[SHORT[args.group]])
    if args.only:
        tasks &= set(args.only.split(","))
    paired = bool(env.get("BASE_ENGINE"))
    names = ["CHROMIUM"] + ["COMP0"] * bool(tasks & set(GROUPS["comp0"])) + ["BASE_HOST", "BASE_ASSETS"] * paired
    for name in names:
        require(env.get(name), f"Set {name}.")
        env[name] = str(Path(env[name]).resolve(strict=True))
    for name, path in (("KS_HOST", "out/ks-serve"), ("KS_ENGINE", "out/ks-engine"), ("KS_ASSETS", "out/assets")):
        env[name] = str(Path(env.get(name) or ROOT / path).resolve(strict=True))
    if paired:
        env["BASE_ENGINE"] = str(Path(env["BASE_ENGINE"]).resolve(strict=True))
        require(env.get("BASE_REVISION"), "Set BASE_REVISION.")
    os.sched_setscheduler(0, os.SCHED_OTHER, os.sched_param(0))
    if os.getpriority(os.PRIO_PROCESS, 0) != 0:
        os.setpriority(os.PRIO_PROCESS, 0, 0)

    head = identify(env, paired) | {"limit": args.limit, "steal": args.steal}
    kept = [json.loads(line) for line in BLOCKS.read_text().splitlines()] if BLOCKS.exists() else []
    if not kept:
        BLOCKS.parent.mkdir(parents=True, exist_ok=True)
        BLOCKS.write_text(json.dumps(head) + "\n")
    else:
        require(kept[0] == head, f"{BLOCKS} is from another build, machine or rule. Move it away.")
    finished = {(b["job"], b["name"], b["target"]) for b in kept[1:] if b["kept"]}

    with tempfile.TemporaryDirectory(prefix="bench-overall-") as tmp:
        # Programs such as ananicy-cpp give everything called `node` the lowest
        # priority, and browsers started by it inherit that if it comes in time.
        node = str(Path(tmp) / "bench-client")
        shutil.copy2(Path(shutil.which("node")).resolve(), node)
        for job in range(args.jobs) if args.job is None else [args.job]:
            for name, target, count in plan(job, tasks, args.runs, paired):
                if (job, name, target) not in finished:
                    repeat_block(args, node, name, target, count, job, env)


def repeat_block(args, node, name, target, count, job, env):
    """Measure a block until one counts, and keep a record of every attempt."""
    for _attempt in range(args.tries):
        wait_until_quiet(args.limit, args.wait)
        load = os.getloadavg()[0]
        start = time.monotonic()
        with Watch() as watch:
            rows = run_block(node, name, target, count, job, env)
        require(not watch.demoted, f"Ran with a low priority: {', '.join(watch.demoted)}")
        quiet = watch.mean <= args.limit and watch.peak <= 2 * args.limit and watch.steal <= args.steal
        good = rows is not None and quiet
        block = {"job": job, "name": name, "target": target, "kept": good, "failed": rows is None,
                 "foreign": round(watch.mean, 2), "peak": round(watch.peak, 2), "steal": round(watch.steal, 2),
                 "load": round(load, 2), "seconds": round(time.monotonic() - start, 1), "rows": rows if good else None}
        with BLOCKS.open("a") as file:
            file.write(json.dumps(block) + "\n")
        print(f"job {job} {name} {target}: {block['seconds']} s, others used {watch.mean:.2f} CPUs, {watch.steal:.1f}% stolen"
              + (", failed" if rows is None else "" if good else ", discarded"), flush=True)
        if good:
            return
    print(f"job {job} {name} {target}: no block counted in {args.tries} attempts", flush=True)


# Results


def collect(paths, **notes):
    """One record per job: the times of every trial that counts, and how quiet the machine was."""
    result, jobs = None, {}
    for path in paths:
        head, *blocks = [json.loads(line) for line in Path(path).read_text().splitlines()]
        system = head.pop("system")
        require(result in (None, head), f"{path} measured something else than the others.")
        result = head
        for block in blocks:
            job = jobs.setdefault((str(path), block["job"]), {"job": block["job"], "system": system, "blocks": [], "times": {}})
            job["blocks"].append(block)
            if block["kept"]:
                for kind, record in block["rows"].items():
                    take(job, block["name"], kind, record)
    require(jobs, "Nothing was measured.")
    for job in jobs.values():
        blocks = job.pop("blocks")
        counted = [b for b in blocks if b["kept"]]
        job |= {"blocks": len(counted), "discarded": sum(not b["kept"] and not b["failed"] for b in blocks),
                "failed": sum(b["failed"] for b in blocks)}
        for key in ("foreign", "steal", "load"):
            job[key] = round(median(b[key] for b in counted), 2) if counted else None
    return dict(notes, **result, measured=time.strftime("%Y-%m-%d"), jobs=sorted(jobs.values(), key=lambda j: j["job"]))


def take(job, name, kind, record):
    """The times of a block. A docs page keeps its own list, since pages differ in size."""
    times = lambda task: job["times"].setdefault(task, {}).setdefault(kind, {})
    if name == "pages":
        for page, rows in record["data"].items():
            for task in PAGES:
                if task in rows[0]:
                    times(task)[page] = [round(row[task], 2) for row in rows]
            check = {(row["passes"], row["violations"]) for row in rows}
            job.setdefault("axe", {}).setdefault(page, {})[kind] = sorted(check)
    elif name == "tests":
        times(name)[""] = [round(record["total"])]
        job.setdefault("tests", {})[kind] = {
            "passed": record["passed"], "failed": record["failed"],
            "failures": sorted(n for n, (status, _ms) in record["results"].items() if status != "passed")}
    else:
        times(name)[""] = [round(row[time_key(name)], 3) for row in record["data"]]


def duration(job, task, kind):
    """The time of a task in a job. Docs pages count alike, however long each takes."""
    pages = job["times"].get(task, {}).get(kind)
    return geometric_mean(median(rows) for rows in pages.values()) if pages else None


def ratios(data, over, under):
    """For every task, group and average: the ratio of two browsers in each job that has all of it."""
    found = {}
    for job in data["jobs"]:
        own = {}
        for task in TASKS:
            a, b = duration(job, task, over), duration(job, task, under)
            if a and b:
                own[task] = a / b
        for name, tasks in [*GROUPS.items(), *AVERAGES.items()]:
            if all(task in own for task in tasks):
                own[name] = geometric_mean(own[task] for task in tasks)
        for name, value in own.items():
            found.setdefault(name, []).append(value)
    return found


def noise_floor(data):
    """How far the ratios of two copies of one build were from 1 in the job where they were furthest, in percent."""
    builds = data["builds"]
    require("baseline" in builds and builds["goose"] == builds["baseline"], "The noise floor needs the same build twice.")
    return {name: (math.exp(max(abs(math.log(r)) for r in values)) - 1) * 100
            for name, values in ratios(data, "goose", "baseline").items()}


def noise_table(data):
    """The noise of every task and group, as Markdown."""
    floor = noise_floor(data)
    cells = [f"{name} ({len(GROUPS[name])})" if name in GROUPS else "**Overall**" if name == "all" else
             "Without the captures" if name == "rest" else f"`{name}`" for name in floor]
    order = sorted(range(len(floor)), key=lambda i: cells[i].startswith("`"))
    values = list(floor.values())
    lines = ["| | Noise | | Noise | | Noise |", "| --- | ---: | --- | ---: | --- | ---: |"]
    rows = [f"{cells[i]} | {values[i]:.1f}%" for i in order]
    lines += ["| " + " | ".join(rows[i:i + 3] + [" | "] * (3 - len(rows[i:i + 3]))) + " |" for i in range(0, len(rows), 3)]
    return "\n".join(lines + [""] + machines(data))


def number(value):
    return f"{value:,.0f}" if value >= 1000 else f"{value:.1f}" if value >= 100 else f"{value:.2f}"


def spread(values):
    return f"{median(values):.2f}" + (f" ({min(values):.2f}–{max(values):.2f})" if len(values) > 1 else "")


def change(values, floor):
    """What a second build did to a time, with a word only if it is more than noise."""
    middle = median(values)
    percent = lambda ratio: f"{round((ratio - 1) * 100) or 0:+d}"
    text = percent(middle) + "%" + (f" ({percent(min(values))} to {percent(max(values))})" if len(values) > 1 else "")
    if floor is None:
        return text
    if (math.exp(abs(math.log(middle))) - 1) * 100 <= max(floor, LEAST_NOISE):
        return text + ", noise"
    return f"**{text}**, " + ("faster" if middle < 1 else "slower")


def summary(data, floors=None):
    """The result as Markdown."""
    floors = floors or {}
    jobs, builds = data["jobs"], data["builds"]
    version = re.search(r"[\d.]+$", data["chromium"])[0]
    surf, paired = builds["goose"]["revision"], "baseline" in builds
    base = builds["baseline"]["revision"] if paired else None
    same = paired and builds["goose"] == builds["baseline"]
    now = ratios(data, "goose", "chromium")
    was = ratios(data, "baseline", "chromium") if paired else {}
    moved = ratios(data, "goose", "baseline") if paired else {}
    lines = []
    if "all" in now:
        lines += [f"**Goose Surf `{surf}` takes {median(now['all']):.2f} times as long as Chromium {version} overall** "
                  f"({min(now['all']):.2f}–{max(now['all']):.2f} in {len(now['all'])} jobs). The goal is {GOAL:.2f} or lower.", "",
                  f"That average hides a lot. The {len(CAPTURE)} capture tasks are at {median(now['Animation and capture']):.2f}, and the other "
                  f"{len(TASKS) - len(CAPTURE)} on their own at {median(now['rest']):.2f}.", ""]
    lines += ["The jobs ran on hosted virtual machines "
              "with 4 CPUs. Chromium uses more threads than Goose Surf, so a desktop with more CPUs can give other ratios.", ""] * hosted(data)
    if same:
        lines += ["Both builds are the same here, so the last column is the noise.", ""]
    columns = [f"`{surf}` / Chromium"] + ([f"`{base}` / Chromium", f"`{surf}` / `{base}`"] if paired else [])

    def row(label, name):
        cells = [spread(now[name]) if name in now else "–"]
        if paired:
            cells += [spread(was[name]) if name in was else "–",
                      change(moved[name], None if same else floors.get(name)) if name in moved else "–"]
        return f"| {label} | " + " | ".join(cells) + " |"

    def header(*names):
        return ["| " + " | ".join(names) + " |", "| --- |" + " ---: |" * (len(names) - 1)]

    groups = [name for name in GROUPS if name in now]
    if groups:
        lines += header("Group", *columns) + [row(f"{name} ({len(GROUPS[name])})", name) for name in groups]
        if "all" in now:
            lines.append(row(f"**Overall** ({len(TASKS)})", "all"))
            lines.append(row(f"Without the captures ({len(AVERAGES['rest'])})", "rest"))
        lines.append("")
    for name, tasks in GROUPS.items():
        tasks = [task for task in tasks if task in now]
        if not tasks:
            continue
        lines += header(name, "Goose Surf (ms)", "Chromium (ms)", *columns)
        for task in tasks:
            times = [median(filter(None, (duration(job, task, kind) for job in jobs))) for kind in BROWSERS]
            cells = row(f"{LABELS[task]} (`{task}`)", task).split(" | ", 1)
            lines.append(f"{cells[0]} | {number(times[0])} | {number(times[1])} | {cells[1]}")
        lines.append("")
    lines += test_counts(data) + machines(data)
    return "\n".join(lines).rstrip()


def hosted(data):
    return any(job["system"].endswith(", 4 logical CPUs") for job in data["jobs"])


def test_counts(data):
    jobs = [job for job in data["jobs"] if "tests" in job]
    if not jobs:
        return []
    names = {"goose": f"Goose Surf `{data['builds']['goose']['revision']}`", "chromium": "Chromium"}
    if "baseline" in data["builds"]:
        names["baseline"] = f"Goose Surf `{data['builds']['baseline']['revision']}`"
    lines = ["| comp0’s browser tests | Passed | Failed |", "| --- | ---: | ---: |"]
    failures = {}
    for kind, name in names.items():
        runs = [job["tests"][kind] for job in jobs if kind in job["tests"]]
        if runs:
            passed, failed = (", ".join(f"{r[key]:,}" for r in runs) for key in ("passed", "failed"))
            lines.append(f"| {name} | {passed} | {failed} |")
            failures[kind] = {}
            for name in (name for r in runs for name in r["failures"]):
                failures[kind][name] = failures[kind].get(name, 0) + 1
    only = {name: count for name, count in sorted(failures.get("goose", {}).items()) if name not in failures.get("chromium", {})}
    lines += ["", "Every test that passes in Chromium passes in Goose Surf." if not only else
              f"{len(only)} failed in Goose Surf and never in Chromium, so the goal isn’t met whatever the times are:"]
    lines += [""] * bool(only) + [f"- `{name}` ({count} of {len(jobs)} jobs)" for name, count in only.items()]
    return lines + [""]


def machines(data):
    jobs = data["jobs"]
    lines = ["| Job | Machine | Others (CPUs) | Stolen | Load before | Blocks | Discarded | Failed |",
             "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |"]
    for job in jobs:
        lines.append(f"| {job['job']} | {job['system']} | {job['foreign']} | {job['steal']}% | {job['load']} "
                     f"| {job['blocks']} | {job['discarded']} | {job['failed']} |")
    wanted = {task for job in jobs for task in job["times"]}
    missing = [f"{task} in job {job['job']}" for job in jobs for task in TASKS if task in wanted
               and any(not job["times"].get(task, {}).get(kind) for kind in kinds("baseline" in data["builds"]))]
    when = f"[{data['measured']}]({data['url']})" if data.get("url") else data["measured"]
    lines += ["", f"{data['chromium']}" + (f", comp0 `{data['comp0']}`" if data["comp0"] else "") + f", {when}. "
              "Ratios are medians over the jobs, with the lowest and the highest in brackets, and each comes from one machine. "
              f"A block of trials counts only if other programs used at most {data['limit']:g} CPUs"
              + (f" and the hypervisor kept at most {data['steal']:g}% of the CPU time." if data["steal"] < 100 else ".")]
    if missing:
        lines += ["", f"No block counted for {', '.join(missing)}. A job without all tasks of a group doesn’t count for that group."]
    if data.get("note"):
        lines += ["", data["note"]]
    if len(jobs) < 5:
        lines += ["", f"**This is a trial with {len(jobs)} job{'s' * (len(jobs) != 1)}. A result needs at least 5.**"]
    return lines


def read(path):
    return json.loads(Path(path).read_text())


def recorded():
    return json.loads(DATA.read_text()) if DATA.exists() else {}


def floors():
    noise = recorded().get("noise")
    return noise_floor(noise) if noise else {}


def write_record(data, name):
    # One job's list of times on a line, so changes are readable in Git.
    text = json.dumps(recorded() | {name: data}, indent=1, ensure_ascii=False)
    DATA.write_text(re.sub(r"\[[^\[\]{}]*\]", lambda m: json.dumps(json.loads(m[0]), ensure_ascii=False), text) + "\n")


def render():
    """Every recorded result between its own markers in docs/benchmarks.md."""
    text = DOC.read_text()
    for name, data in recorded().items():
        start, end = f"<!-- benchmarks:{name} -->", f"<!-- /benchmarks:{name} -->"
        require(text.count(start) == text.count(end) == 1, f"Missing or duplicated markers for {name}")
        before, tail = text.split(start)
        body = noise_table(data) if name == "noise" else summary(data, floors())
        text = before + start + "\n\n" + body + "\n\n" + end + tail.split(end)[1]
    return text


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("measure")
    run.add_argument("--group", choices=["all", *SHORT], default="all")
    run.add_argument("--only", help="tasks to measure, separated by commas")
    run.add_argument("--jobs", type=int, default=4, help="how often to measure everything")
    run.add_argument("--job", type=int, help="measure once, as the job of this number")
    run.add_argument("--runs", type=int, default=6, help="trials of a task in a job")
    run.add_argument("--limit", type=float, default=2.5, help="CPUs that other programs may keep busy")
    run.add_argument("--steal", type=float, default=3, help="percent of the CPU time that the hypervisor may keep")
    run.add_argument("--tries", type=int, default=100, help="attempts at a block before it is left out")
    run.add_argument("--wait", type=float, default=720, help="minutes to wait for a quiet machine")
    gather = commands.add_parser("collect")
    gather.add_argument("blocks", nargs="+")
    gather.add_argument("-o", "--output", required=True)
    gather.add_argument("--url", help="where it was measured")
    commands.add_parser("summary").add_argument("result")
    keep = commands.add_parser("record")
    keep.add_argument("result")
    keep.add_argument("--as", dest="name", default="overall")
    keep.add_argument("--note", help="what to say below the result")
    commands.add_parser("render")
    commands.add_parser("check")
    args = parser.parse_args()
    if args.command == "measure":
        measure(args)
    elif args.command == "collect":
        Path(args.output).write_text(json.dumps(collect(args.blocks, **({"url": args.url} if args.url else {})), ensure_ascii=False) + "\n")
    elif args.command == "summary":
        print(summary(read(args.result), floors()))
    else:
        if args.command == "record":
            write_record(read(args.result) | ({"note": args.note} if args.note else {}), args.name)
        text = render()
        if args.command == "check":
            require(text == DOC.read_text(), "docs/benchmarks.md is out of date. Run with render.")
        else:
            DOC.write_text(text)


if __name__ == "__main__":
    main()
