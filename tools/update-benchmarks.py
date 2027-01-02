#!/usr/bin/env python3
"""Measure Goose Surf and update the README charts, tables and source data."""

import argparse
from contextlib import contextmanager, nullcontext
from datetime import datetime, timezone
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
import importlib.util
import json
import math
import os
from pathlib import Path
import platform
import re
from statistics import median
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = Path("docs/local-workloads.json")
SIZES = Path("docs/runtime-size.json")
BROWSERS = ("goose", "chromium", "kitesurf")
LABELS = ("Goose Surf", "Chromium", "Kitesurf")
COLORS = ("#12CDA3", "#569DFF", "#FF9954")
WORK = """script static resize dom app compute collation array collections
typedArrays typedInputs wasmValidation wasmDecode""".split()
CAPTURE = "paint mixed layers effects cards sparse separated masks children backdrop canvas".split()
TASKS = WORK + CAPTURE
EXTRA = ["startup", "motion", "stream"]
RUNS = 12
STREAM_RUNS = 5


def output(*args, env=None):
    return subprocess.check_output(args, text=True, env=env).strip()


def fingerprint():
    digest = sha256()
    for name in ("bench-browser.mjs", "reference-png.mjs", "footprint.py"):
        digest.update((Path("tools") / name).read_bytes())
    return digest.hexdigest()


def machine():
    cpu = Path("/proc/cpuinfo").read_text().split("model name", 1)[-1].splitlines()[0]
    cpu = re.sub(r" \d+-Core Processor$", "", cpu.partition(":")[2].strip())
    arch = platform.machine().replace("x86_64", "x86-64")
    return f"{platform.system()} {arch}, {cpu}, {os.cpu_count()} logical CPUs"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


@contextmanager
def references(env, image):
    """Use one local Kitesurf instance, including its whole process tree."""
    require(env.get("CHROMIUM"), "Set CHROMIUM to the unpacked chrome-headless-shell executable.")
    env["CHROMIUM"] = str(Path(env["CHROMIUM"]).resolve(strict=True))
    version = output(env["CHROMIUM"], "--version")
    cid = output("podman", "run", "--pull=never", "-d", "--rm", "-p", "127.0.0.1::8787", image)
    try:
        addr = output("podman", "port", cid, "8787/tcp")
        env["KITESURF_WS"] = f"ws://{addr}/devtools/browser"
        env["KITESURF_PID"] = output("podman", "inspect", "-f", "{{.State.Pid}}", cid)
        # Podman may accept TCP connections before the server starts.
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            conn = HTTPConnection(addr, timeout=1)
            try:
                conn.request("GET", "/json/version")
                if conn.getresponse().status == 200:
                    break
            except (OSError, HTTPException):
                pass
            finally:
                conn.close()
            time.sleep(0.1)
        else:
            raise SystemExit("Local Kitesurf did not start within 30 seconds.")
        # Use the same image for the installed size, even if a tag moves.
        yield version, output("podman", "inspect", "-f", "{{.Image}}", cid)
    finally:
        subprocess.run(["podman", "stop", "-t", "1", cid], check=True, stdout=subprocess.DEVNULL)


def verify_record(task, kind, record):
    rows = record["data"]
    where = f"{kind} / {task}"
    count = STREAM_RUNS if task == "stream" else RUNS
    require(len(rows) == record["runs"] == count, f"Unexpected trial count for {where}")
    require(all(row.keys() == record["median"].keys() for row in rows), f"Inconsistent fields for {where}")
    for key, value in record["median"].items():
        values = [row[key] for row in rows]
        if value is None and all(x is None for x in values):
            continue
        require(all(isinstance(x, (int, float)) and math.isfinite(x) for x in values)
                and median(values) == value, f"Invalid {key} median for {where}")
    metric = time_key(task)
    require(all(row["pss"] > 0 and row[metric] > 0 for row in rows), f"Missing measurements for {where}")
    if task == "stream":
        require(all(row["callbacks"] == 180 and 0 < row["distinct"] <= 180 and row["cpuMs"] > 0 for row in rows),
                f"Incomplete live capture for {where}")


def time_key(task):
    if task in CAPTURE:
        return "medianCaptureMs"
    return {"motion": "medianIntervalMs", "stream": "deliveredFps"}.get(task, "total")


def validate(samples, sizes):
    for name in ("revision", "measured", "system", "references", "chromium", "kitesurfImage"):
        require(samples[name] == sizes[name], f"Metadata differs between the two data files for {name}")
    if samples["sameRun"]:
        require(all(samples["references"][k] == samples[k] for k in ("revision", "system", "measured")),
                "The joint run has inconsistent reference metadata.")
    require(samples["kitesurfImage"].removeprefix("sha256:") == sizes["runtimes"]["kitesurf"]["imageId"],
            "The timing and size measurements use different Kitesurf images.")
    for name in BROWSERS:
        size = sizes["runtimes"][name]
        require(0 < size["installedBytes"] <= size["withLinkedLibrariesBytes"] <= size["withAllLibrariesBytes"],
                f"Inconsistent installed size for {name}")
    for task in TASKS + EXTRA:
        group = samples["workloads"][task]
        loads = (group.get("loadAverage1mBefore"), group.get("referenceLoadAverage1mBefore"))
        require(all(isinstance(x, (int, float)) and math.isfinite(x) and x >= 0 for x in loads),
                f"Missing or invalid load averages for {task}")
        require(not samples["sameRun"] or loads[0] == loads[1],
                f"Mismatched load averages for a joint run of {task}")
        records = group["browsers"]
        expected = BROWSERS[:2] if task == "startup" else BROWSERS
        require(set(records) == set(expected), f"Unexpected browsers for {task}")
        for kind in expected:
            verify_record(task, kind, records[kind])


def trials(task, env, compare):
    env["RUNS"] = str(STREAM_RUNS if task == "stream" else RUNS)
    print(f"{task} ({env['RUNS']} trials)", flush=True)
    load = round(os.getloadavg()[0], 2)
    lines = output("node", "tools/bench-browser.mjs", "compare" if compare else "goose", task, env=env)
    expected = BROWSERS[:2] if task == "startup" else BROWSERS
    pending = set(expected if compare else ["goose"])
    records = {}
    for line in lines.splitlines():
        row = json.loads(line)
        kind = row.pop("kind")
        require(kind in pending and row.pop("workload") == task, f"Unexpected result for {task}")
        pending.remove(kind)
        verify_record(task, kind, row)
        records[kind] = row
    require(not pending, f"Missing results for {task}")
    return records, load


def compare_script(samples, env):
    # Keep the rotating trials separate from the cached chart values.
    with references(env, samples["kitesurfImage"]) as (version, image):
        require(version == samples["chromium"] and image == samples["kitesurfImage"].removeprefix("sha256:"),
                "Reference browsers differ from the cache. Use --refresh-references to replace it.")
        measured = datetime.now(timezone.utc).isoformat()
        records, load = trials("script", env, True)
        samples["scriptComparison"] = dict(revision=samples["revision"], measured=measured,
                                           chromium=version, kitesurfImage=image, workload="script",
                                           loadAverage1mBefore=load, browsers=records)


def measure(samples, sizes, args):
    env = dict(os.environ, CPU_TIME="1", CAST_FRAMES="180", KS_COMPACT_HOST="1", KS_BROTLI="1", KS_WEBGL2="1")
    env.pop("BASE_ENGINE", None)
    if (ROOT / "examples/node_modules/playwright-core").exists():
        env.setdefault("KITESURF_TEST_DEPS", str(ROOT / "examples"))
    if not args.refresh_references:
        validate(samples, sizes)
        require(samples["references"]["benchmarkSha256"] == fingerprint(),
                "The measurement code changed. Recheck all three browsers with --refresh-references.")
        print("Keeping the recorded Chromium and Kitesurf trials from", samples["references"]["revision"])
    revision = output("git", "rev-parse", "--short", "HEAD")
    if output("git", "status", "--porcelain", "--", "build.sh", "src", "host", "fonts", "tools/pack-assets.py"):
        revision += "+local"
    if not args.use_build:
        subprocess.run(["bash", "build.sh", "--browser"], env=env, check=True)
    metadata = dict(revision=revision, measured=datetime.now(timezone.utc).date().isoformat(), system=machine())
    with tempfile.TemporaryDirectory(prefix="goose-report-") as tmp:
        runtime = Path(tmp) / "runtime"
        subprocess.run([sys.executable, "tools/pack-assets.py", "--runtime", "out", runtime], check=True)
        env.update(KS_HOST=str(runtime / "ks-serve"), KS_ENGINE=str(runtime / "ks-engine"),
                   KS_ASSETS=str(runtime / "assets"))
        with references(env, args.kitesurf_image) if args.refresh_references else nullcontext() as refs:
            command = [sys.executable, "tools/footprint.py", runtime]
            if refs:
                version, image = refs
                command.extend(["--chromium", env["CHROMIUM"], "--kitesurf-image", image])
            sizes["runtimes"].update(json.loads(output(*command)))
            if refs:
                metadata.update(references={**metadata, "benchmarkSha256": fingerprint()},
                                chromium=version, kitesurfImage="sha256:" + sizes["runtimes"]["kitesurf"]["imageId"])
            for data in samples, sizes:
                data.update(metadata)
            # Validate live capture on the selected browsers before the
            # longer screenshot batches. Keep every trial and check.
            for task in ["stream"] + [t for t in EXTRA if t != "stream"] + TASKS:
                group = samples["workloads"][task]
                records, load = trials(task, env, bool(refs))
                group["browsers"].update(records)
                group["loadAverage1mBefore"] = load
                if refs:
                    group["referenceLoadAverage1mBefore"] = load
        samples.pop("scriptComparison", None)
        if args.compare_script:
            compare_script(samples, env)
    samples["sameRun"] = args.refresh_references
    samples["method"] = (
        f"tools/bench-browser.mjs with CPU_TIME=1 and one discarded warmup. {RUNS} trials per workload, "
        f"{STREAM_RUNS} for stream with 180 frames. Startup covers fresh processes. Other workloads use fresh pages. "
        + ("Browser order rotates within each workload." if args.refresh_references else
           "Goose Surf ran separately. The stored Chromium and Kitesurf samples come from a rotating comparison.")
    )
    validate(samples, sizes)


def chart(title, values, unit):
    # The longest bar leaves room for its value at the right edge.
    lines = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="132" viewBox="0 0 720 132" role="img">',
        f'  <title>{title}</title>',
        '  <style>',
        '    text { font: 600 18px system-ui, sans-serif; fill: #263445; font-variant-numeric: tabular-nums }',
        '    @media (prefers-color-scheme: dark) { text { fill: #EBF2FF } }',
        '  </style>',
    ]
    for row, (label, color, value) in enumerate(zip(LABELS, COLORS, values)):
        y = 28 + row * 44
        width = 456 * value / max(values)
        lines.extend([
            f'  <text x="0" y="{y}">{label}</text>',
            f'  <rect x="134" y="{y-19}" width="{width:.2f}" height="26" rx="6" fill="{color}"/>',
            f'  <text x="{147+width:.2f}" y="{y}">{value:.2f} {unit}</text>',
        ])
    return "\n".join(lines + ["</svg>", ""])


def difference(value, other, unit):
    percent = round(100 * (value / other - 1))
    if not percent:
        return f"about as much {unit} as"
    return f"{abs(percent)}% {'less' if percent < 0 else 'more'} {unit} than"


def replace_block(text, key, body):
    start = f"<!-- benchmarks:{key} -->"
    end = f"<!-- /benchmarks:{key} -->"
    require(text.count(start) == text.count(end) == 1, f"Missing or duplicated markers for {key}")
    before, _, rest = text.partition(start)
    require(end in rest, f"Reversed markers for {key}")
    return before + start + "\n\n" + body.strip() + "\n\n" + end + rest.split(end, 1)[1]


def hosted():
    """What the Speed comparison workflow last measured: a description, and the times of Goose Surf and Chromium."""
    spec = importlib.util.spec_from_file_location("bench_overall", ROOT / "tools/bench-overall.py")
    bench = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bench)
    data = bench.recorded()["overall"]
    times = {task: [median(filter(None, (bench.duration(job, task, kind) for job in data["jobs"]))) for kind in bench.BROWSERS]
             for task in TASKS + ["startup"]}
    ratios = {name: median(values) for name, values in bench.ratios(data, "goose", "chromium").items()}
    return data, times, ratios


def render(samples, sizes):
    data = samples["workloads"]
    files = {}
    # Times only say something about two browsers that ran on one machine.
    # Without that for the local samples, they come from the workflow.
    speed, times_of, ratios = (None, None, None) if samples["sameRun"] else hosted()

    def series(task, field=None):
        if times_of and field is None:
            return times_of[task]
        field = field or time_key(task)
        divisor = 1024 if field == "pss" else 1
        return [data[task]["browsers"][k]["median"][field] / divisor
                for k in BROWSERS if k in data[task]["browsers"]]

    def runtime(field):
        return [sizes["runtimes"][k][field] / 2**20 for k in BROWSERS]

    def figure(name, title, values, unit):
        path = Path(f"docs/charts/{name}.svg")
        files[path] = chart(title, values, unit)
        numbers = ", ".join(f"{label} {v:.2f}" for label, v in zip(LABELS, values))
        return f"![{title}. {numbers}.]({path})"

    revision = samples["revision"]
    refs = samples["references"]
    version = re.search(r"\d+(?=\.)", samples["chromium"])
    chrome = f"Chromium {version[0]}" if version else "Chromium"
    page = series("script")
    pss = series("script", "pss")
    startup = series("startup")
    paint, canvas = series("paint"), series("canvas")
    live_fps = series("stream", "deliveredFps")
    installed, linked, full = map(runtime, ("installedBytes", "withLinkedLibrariesBytes", "withAllLibrariesBytes"))
    def fastest(task):
        """The place of the fastest browser. Medians over several machines can't tell, the ratios from each can."""
        times = series(task)
        return int(ratios[task] >= 1) if speed else times.index(min(times))

    leads = sum(fastest(task) == 0 for task in TASKS)
    low_ram = sum(series(task, "pss")[0] < min(series(task, "pss")[1:]) for task in TASKS)
    count = len(TASKS)
    ram_count = f"all {count}" if low_ram == count else f"{low_ram} of {count}"
    verdict = (f"Goose Surf was {'faster than Chromium' if speed else 'fastest'} on **{leads} of {count} tasks** "
               f"and used the least\nmemory on **{ram_count}**.")
    # Distinguish the record filter from the separate row replacement test.
    # Only name outright winners, and keep the summary short.
    names = {
        "script": "the scripted page", "static": "the HTML page", "resize": "resizing",
        "dom": "row replacement", "app": "the record filter",
        "compute": "the JavaScript computation", "collation": "German collation",
        "array": "sparse arrays", "collections": "keyed collections",
        "typedArrays": "typed array callbacks", "typedInputs": "typed array construction",
        "wasmValidation": "WebAssembly validation", "wasmDecode": "WebAssembly decoding",
        "paint": "moving boxes", "mixed": "mixed shapes", "layers": "nested layers",
        "effects": "blending and filters", "cards": "moving labels",
        "sparse": "neighboring cards", "separated": "distant cards", "masks": "masks",
        "children": "cards with changing children", "backdrop": "backdrop filters", "canvas": "canvas updates",
    }
    if 0 < count - leads <= 4:
        for i in (1, 2):
            wins = [names[task] for task in TASKS if fastest(task) == i]
            if wins:
                listing = " and ".join(wins) if len(wins) <= 2 else ", ".join(wins[:-1]) + ", and " + wins[-1]
                verdict += f" {LABELS[i]} was fastest on {listing}."
    memory_note = (f"Memory is that of Goose Surf `{revision}` on {samples['measured']} and of {chrome} and Kitesurf on "
                   f"{refs['measured']}.")
    if speed:
        note = (f"The times are from [hosted virtual machines with 4 CPUs]({{docs}}#overall-against-chromium), where "
                f"Goose Surf `{speed['builds']['goose']['revision']}`\nand {chrome} took turns on {speed['measured']}. "
                f"They are medians over {len(speed['jobs'])} machines. {memory_note}")
    else:
        note = (f"We tested Goose Surf `{revision}`, {chrome} and Kitesurf on one shared\n"
                f"Linux machine on {samples['measured']}, rotating browser order between trials.")

    comparison = ""
    if extra := samples.get("scriptComparison"):
        require(extra["revision"].startswith(revision) and extra["workload"] == "script"
                and extra["chromium"] == samples["chromium"]
                and extra["kitesurfImage"] == samples["kitesurfImage"].removeprefix("sha256:"),
                "The additional script comparison belongs to another build.")
        require(set(extra["browsers"]) == set(BROWSERS), "Unexpected browsers in the rotating comparison")
        times = []
        for kind in BROWSERS:
            row = extra["browsers"][kind]
            verify_record("script", kind, row)
            times.append(row["median"]["total"])
        comparison = (f"\n\nThe chart uses saved reference trials. In a separate [rotating comparison]"
                      f"(docs/local-workloads.json) of the same task, Goose Surf took **{times[0]:.2f} ms**, "
                      f"Chromium {times[1]:.2f} ms and Kitesurf {times[2]:.2f} ms. "
                      "All three ran on the same machine, with 12 trials each.")
        if "loadAverage1mBefore" in extra:
            comparison += f" The one-minute system load was {extra['loadAverage1mBefore']:.1f} before this comparison."

    overall = "" if not speed else f"""
Over [30 tasks that count alike](docs/benchmarks.md#overall-against-chromium) it takes **{ratios["all"]:.2f} times as long as Chromium**:
{ratios["Animation and capture"]:.2f} for captures, {ratios["Startup"]:.2f} for startup, {ratios["Pages and scripts"]:.2f} for pages and scripts, and {ratios["comp0"]:.2f} for a React component library’s
tests and docs pages, where it is the slower one.
"""
    readme = f"""
{verdict}
{overall}
The [Linux x64 runtime](ROADMAP.md#distribution-size) takes **{installed[0]:.2f} MiB** on disk,
compared with {installed[1]:.2f} MiB for Chromium’s headless shell and {installed[2]:.2f} MiB for
Kitesurf with `workerd`. Including linked libraries brings Goose Surf to {full[0]:.2f} MiB.

{note.replace("{docs}", "docs/benchmarks.md")}
Each chart shows medians in an open browser. Lower is better.

### Render a 500-row page and capture a PNG in {page[0]:.2f} ms

JavaScript built the rows, changed the first row’s height 20 times and read
the layout after each change. The timer stopped when Playwright received
the 1280 × 800 PNG.

{figure("page-time", "Page load, updates and PNG capture in milliseconds", page, "ms")}{comparison}

[Starting a fresh browser](docs/benchmarks.md#starting-a-fresh-browser) and running the same task
took **{startup[0]:.2f} ms** in Goose Surf and {startup[1]:.2f} ms in Chromium.

### {pss[0]:.2f} MiB of memory after the screenshot

Goose Surf used **{difference(pss[0], pss[1], "memory")} Chromium** on this page.
We measured proportional set size (PSS) across browser processes, counting
each process’s share of shared memory.

{figure("page-memory", "Browser process tree memory in MiB", pss, "MiB")}

### Update a canvas chart and capture the page in {canvas[0]:.2f} ms

We moved one bar on a 1000 × 640 canvas and captured the full 1280 × 800 viewport.
Goose Surf reuses parts of the PNG where pixels haven’t changed.

{figure("canvas", "Draw a bar on a canvas and capture the page in milliseconds", canvas, "ms")}

### Capture an animation at a chosen time in {paint[0]:.2f} ms

We paused 48 moving boxes. Each measurement starts when we set the animation
time and ends when Playwright receives the PNG.

{figure("animation", "Animation seek and PNG capture in milliseconds", paint, "ms")}
"""
    if not speed:
        readme += f"""
In a separate [live capture test](ROADMAP.md#live-capture-during-animation), Goose Surf
delivered **{live_fps[0]:.2f} distinct images per second**, Chromium {live_fps[1]:.2f} and Kitesurf {live_fps[2]:.2f}.
"""
    files[Path("README.md")] = replace_block(Path("README.md").read_text(), "highlights", readme)

    doc = Path("docs/benchmarks.md")
    text = doc.read_text()
    summary = f"""
{verdict}
The selection includes several related capture scenes,
so the count depends on the mix of tests.

{note.replace("{docs}", "")}
"""
    if speed:
        summary += f"""
An earlier version of this page divided times of Goose Surf on an {samples["system"].split(", ")[1]} by saved times
of the other browsers on a faster {refs["system"].split(", ")[1]}, and the two ran under different loads. Those ratios
were not valid, and they are gone.
"""
    else:
        readings = [data[task]["loadAverage1mBefore"] for task in TASKS + EXTRA]
        summary += (f"\nAll ran on {samples['system']}. The one-minute system load average before each task ranged from "
                    f"{min(readings):.1f} to {max(readings):.1f}. Machine load can affect timing.")
    text = replace_block(text, "summary", summary)
    for section, tasks in [("pages", WORK), ("capture", CAPTURE)]:
        table = [f"| Task | Goose Surf | {chrome} | Kitesurf |", "| --- | ---: | ---: | ---: |"]
        for task in tasks:
            # Keep task descriptions editable alongside the tables.
            own = text.split(f"<!-- benchmarks:{section} -->")[1].split(f"<!-- /benchmarks:{section} -->")[0]
            labels = re.findall(rf"^\| ([^|\n]+\(`{task}`\)) \|", own, re.M)
            require(len(labels) == 1, f"Missing or duplicated benchmark row for {task}")
            times = series(task)
            cells = [labels[0]]
            for i, ram in enumerate(series(task, "pss")):
                value = times[i] if i < len(times) else None
                elapsed = "—" if value is None else f"**{value:.2f}**" if i == fastest(task) else f"{value:.2f}"
                cells.append(f"{elapsed} / {ram:.1f}")
            table.append("| " + " | ".join(cells) + " |")
        text = replace_block(text, section, "\n".join(table))
    extra_table = [f"| Median | Goose Surf | {chrome} | Kitesurf |", "| --- | ---: | ---: | ---: |"]
    live_rows = [] if speed else [
        ("Time between animation callbacks (ms)", series("motion")),
        ("Distinct images per second", live_fps),
        ("95th percentile gap between images (ms)", series("stream", "p95GapMs")),
    ]
    for label, values in [("Launch to first PNG (ms)", startup), *live_rows]:
        cells = [f"{v:.2f}" for v in values]
        if len(cells) < len(BROWSERS):
            cells.append("—")
        extra_table.append("| " + " | ".join([label, *cells]) + " |")
    files[doc] = replace_block(text, "extra", "\n".join(extra_table))

    road = Path("ROADMAP.md")
    text = replace_block(road.read_text(), "measured", f"""
At `{speed["builds"]["goose"]["revision"] if speed else revision}` the scripted 500-row page took **{page[0]:.2f} ms**, and
**{pss[0]:.2f} MiB** of browser-tree PSS at `{revision}`. {verdict} See the [complete table](docs/benchmarks.md#chart-data)
and [individual samples](docs/local-workloads.json).
""")
    live_note = note if not speed else (
        f"Goose Surf `{revision}` ran on {samples['system']}, and the others earlier on {refs['system']}.\n"
        "The machines and their loads differ, so the rows don’t compare the browsers.")
    live = [f"""The [live comparison](docs/local-workloads.json) used {STREAM_RUNS} runs of 180 animation
callbacks. Each changed the page while 48 cards moved. The client
acknowledged each PNG and checked the frame counter and progress bar.
CPU per image is the median of each trial’s CPU time divided by the
number of distinct images in that trial.

{live_note}

| Browser | Distinct images | Images/s | 95th percentile gap | CPU per image | PSS |
| --- | ---: | ---: | ---: | ---: | ---: |"""]
    for name, kind in zip(("Goose Surf", chrome, "Kitesurf"), BROWSERS):
        trial = data["stream"]["browsers"][kind]
        cpu = median(row["cpuMs"] / row["distinct"] for row in trial["data"])
        m = trial["median"]
        live.append(f"| {name} | {m['distinct']} | {m['deliveredFps']:.2f} | {m['p95GapMs']:.2f} ms "
                    f"| {cpu:.2f} ms | {m['pss']/1024:.2f} MiB |")
    text = replace_block(text, "live", "\n".join(live))
    kite = sizes["runtimes"]["kitesurf"]
    text = replace_block(text, "size", f"""
The [runtime measurements](docs/runtime-size.json) count the files needed
for each browser. Goose Surf `{revision}` includes the engine, native host,
packed assets and optional service modules. Kitesurf includes
{kite["applicationBytes"]/2**20:.2f} MiB in `/opt/kitesurf` and {kite["workerdBytes"]/2**20:.2f} MiB for `workerd`.
Chromium includes the full unpacked headless shell directory.

| Installed files in MiB | Goose Surf | {chrome} | Kitesurf |
| --- | ---: | ---: | ---: |
| Browser runtime | {installed[0]:.2f} | {installed[1]:.2f} | {installed[2]:.2f} |
| With libraries linked to the executables | {linked[0]:.2f} | {linked[1]:.2f} | {linked[2]:.2f} |
| With service libraries too | {full[0]:.2f} | {full[1]:.2f} | {full[2]:.2f} |
""")
    files[road] = text
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="check the report against stored samples without writing")
    mode.add_argument("--render", action="store_true", help="redraw from recorded data without running browsers")
    mode.add_argument("--refresh-references", "--bust-cache", action="store_true",
                      help="also measure CHROMIUM and a local Kitesurf Podman image")
    mode.add_argument("--compare-script", action="store_true",
                      help="also rotate all three browsers on the 500-row task, keeping cached chart references")
    parser.add_argument("--kitesurf-image", default="ghcr.io/cloudflare/kitesurf:latest")
    parser.add_argument("--use-build", action="store_true", help="reuse the current compact build in out/")
    args = parser.parse_args()
    os.chdir(ROOT)
    samples = json.loads(SAMPLES.read_text())
    sizes = json.loads(SIZES.read_text())
    files = {}
    if args.check or args.render:
        validate(samples, sizes)
    else:
        measure(samples, sizes, args)
        text = json.dumps(samples, indent=2, ensure_ascii=False)
        # Keep each trial on one line so changes are readable in Git.
        files[SAMPLES] = re.sub(r"\{[^{}\[\]]*\}", lambda m: json.dumps(json.loads(m[0])), text) + "\n"
        files[SIZES] = json.dumps(sizes, indent=2, ensure_ascii=False) + "\n"
    files.update(render(samples, sizes))
    changed = [path for path, content in files.items() if not path.exists() or path.read_text() != content]
    if args.check:
        require(not changed, "Out of date. Run with --render to update " + ", ".join(map(str, changed)))
    for path in changed:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(files[path])
        print("Updated", path)
    print("Report matches the recorded measurements for Goose Surf", samples["revision"])


if __name__ == "__main__":
    main()
