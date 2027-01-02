#!/usr/bin/env python3
"""Show where Goose Surf spends the time of the tasks in tools/bench-overall.py.

  KITESURF_TEST_DEPS=... python3 tools/profile-tasks.py compute app --runs 30
  COMP0=... python3 tools/profile-tasks.py load hydrate axe interact --runs 5

Samples every process of a run with Linux perf, but counts only what falls
between the times that the benchmark takes in a trial. Needs the build that is
in out/. Names come from a second build of the same engine, which has to be the
same program byte for byte.
"""

import argparse
from bisect import bisect_right
from collections import Counter, defaultdict
import json
import os
from pathlib import Path
import re
import shutil
from statistics import median
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out/profile"
# Source files by the work they do. Anything else of the engine is "Other".
KINDS = {
    "JavaScript": "es_vm es_jit es_tier es_core es_lib es_lib2 es_lib3 es_kept es_regex es_typed es_math es_bigint es_run es_clone es_normalize ks_intl",
    "Parsing and compiling scripts": "es_parse es_compile",
    "Garbage collection": "es_gc es_script_gc ks_discard",
    "WebAssembly": "es_wasm es_wasm_run",
    "DOM": "ks_dom ks_html ks_web ks_damage ks_encoding",
    "Style": "ks_css ks_sel ks_container ks_hints ks_color ks_counter_style ks_fontrules",
    "Layout": "ks_layout ks_place ks_keep ks_font ks_shape ks_breaks ks_bidi ks_grid ks_table ks_columns ks_letters ks_reach ks_case ks_snap ks_justify ks_spacing ks_fallback ks_shapes ks_ruby ks_vertical ks_pages ks_view",
    "Paint and PNG": "ks_paint ks_draw ks_deflate ks_png ks_image ks_canvas ks_filter ks_svg ks_border ks_stroke ks_shown ks_colour_glyph ks_cff ks_vp8enc",
    "Page start and messages": "ks_page ks_engine ks_json_parse ks_snapshot ks_prelude ks_prelude_io ks_realm ks_sandbox ks_linux ks_linux_host ks_inflate ks_assets",
}
# Writes down the times that the benchmark takes while it measures.
MARKS = """
import { writeFileSync } from 'node:fs';
const now = performance.now.bind(performance), marks = [];
performance.now = () => {
  const at = now();
  if (/ (measure.*bench-browser|visit.*bench-comp0)\\.mjs/.test(new Error().stack.split('\\n')[2])) marks.push(Number(process.hrtime.bigint()));
  return at;
};
process.on('exit', () => marks.length && writeFileSync(process.env.PROFILE_MARKS, JSON.stringify([process.pid, marks])));
"""
# The times that tools/bench-comp0.mjs takes on a page, and between which two each task is.
PAGES = {"load": (0, 1), "hydrate": (1, 2), "axe": (2, 4), "interact": (5, 6)}


def leb(data, at):
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 127) << shift
        shift += 7
        if byte < 128:
            return value, at


def wasm_names(data):
    """The names that a module's name section gives its functions."""
    names = {}
    at = 8
    while at < len(data):
        kind, (size, start) = data[at], leb(data, at + 1)
        at = start + size
        if kind:
            continue
        length, i = leb(data, start)
        if data[i:i + length] != b"name":
            continue
        i += length
        while i < at:
            part, (size, start) = data[i], leb(data, i + 1)
            i = start + size
            if part == 1:
                count, j = leb(data, start)
                for _ in range(count):
                    index, j = leb(data, j)
                    length, j = leb(data, j)
                    names[index] = data[j:j + length].decode()
                    j += length
    return names


def build_names(engine):
    """Addresses of the engine's functions in order, with the name of each."""
    wasm, twin = OUT / "ks-engine.wasm", OUT / "ks-engine"
    script = (ROOT / "build.sh").read_text()
    script = script[script.index("source tools/toolchain.sh"):script.index('build_phase()')]
    compiler, backend = subprocess.check_output(["bash", "-euc", script + 'echo "$goosew" "$wtime"'], cwd=ROOT, text=True).split()[-2:]
    if not twin.exists() or twin.read_bytes() != engine.read_bytes():
        quiet = {"cwd": ROOT, "check": True, "stderr": subprocess.DEVNULL}
        subprocess.run([compiler, "src/ks_engine.goose", "--target", "wasm-direct", "--wasm-memory64", "--wasm-sparse-stacks",
                        "--wasm-stack-reserve", "2G", "--wasm-bundled-host", "-O2", "--wasm-names", "-o", wasm], **quiet)
        subprocess.run([f"{backend}/wtime-aot", wasm, "--backend", "x64", "--target-cpu", "x86-64-v3", "--whole-program",
                        "--function-map", "--host", "out/ks-linux-host.wasm", "-o", twin], **quiet)
    if twin.read_bytes() != engine.read_bytes():
        raise SystemExit("The engine isn't what these sources build. Run bash build.sh --browser first.")
    names = wasm_names(wasm.read_bytes())
    table = sorted((int(a, 16), int(i)) for a, i in (line.split() for line in (OUT / "ks-engine.map").read_text().splitlines()))
    return [a for a, _ in table], [names.get(i, f"runtime {i}") for _, i in table]


def function_kinds():
    """What kind of work each function of the engine is, by the file that has it."""
    kind_of = {name: kind for kind, files in KINDS.items() for name in files.split()}
    found = defaultdict(Counter)
    for path in (ROOT / "src").glob("**/*.goose"):
        for name in re.findall(r"^(?:export |recursive |inline )*fn (\w+)", path.read_text(), re.M):
            found[name][kind_of.get(path.stem, "Other")] += 1
    return {name: kinds.most_common(1)[0][0] for name, kinds in found.items()}


def record(name, script, args):
    """Run a benchmark under perf. Returns its samples, its times and its result."""
    data, marks = OUT / f"{name}.perf", OUT / f"{name}.json"
    # A different name than `node`, which desktop schedulers give a low priority.
    client = OUT / "bench-client"
    if not client.exists():
        shutil.copy2(Path(shutil.which("node")).resolve(), client)
    env = dict(os.environ, RUNS=str(args.runs), KS_HOST="out/ks-serve", PROFILE_MARKS=str(marks))
    hook = OUT / "marks.mjs"
    hook.write_text(MARKS)
    result = subprocess.check_output(
        ["perf", "record", "-q", "-e", "cpu-clock:u", "-F", str(args.frequency), "-k", "CLOCK_MONOTONIC", "-o", data, "--",
         client, "--import", hook.as_uri(), *script], env=env, cwd=ROOT, text=True)
    client_pid, times = json.loads(marks.read_text())
    text = subprocess.run(["perf", "script", "-i", data, "-F", "comm,pid,time,ip,dso", "--ns"],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=True).stdout
    samples = []
    for line in text.splitlines():
        found = re.match(r"\s*(.+?)\s+(\d+)\s+(\d+)\.(\d{9}):\s+([0-9a-f]+)\s.*\((.*)\)$", line)
        if found:
            samples.append((int(found[3]) * 10**9 + int(found[4]), int(found[2]) == client_pid, int(found[5], 16), found[6]))
    return samples, times, json.loads(result.splitlines()[-1])


def report(title, samples, windows, args, table, kinds):
    starts = [w[0] for w in windows]
    addresses, names = table
    shares, functions = Counter(), Counter()
    for at, client, address, program in samples:
        i = bisect_right(starts, at) - 1
        if i < 0 or at > windows[i][1]:
            continue
        if program.endswith("/ks-engine"):
            k = bisect_right(addresses, address) - 1
            name = names[k] if k >= 0 else "?"
            kind = "Runtime (copies, memory)" if name.startswith("runtime ") else kinds.get(name, "Other")
            functions[name, kind] += 1
        elif client:
            kind = "Client (Playwright)"
        elif program.endswith("/ks-serve"):
            kind = "Browser process"
        else:
            kind = "Web server"
        shares[kind] += 1
    unit = 1000 / args.frequency / len(windows)
    mean = sum(b - a for a, b in windows) / len(windows) / 1e6
    print(f"\n{title}: {median(b - a for a, b in windows) / 1e6:.2f} ms (mean {mean:.2f}), {len(windows)} times")
    for kind, count in shares.most_common():
        print(f"  {count * unit:8.2f} ms  {count * unit / mean * 100:4.0f}%  {kind}")
    rest = mean - sum(shares.values()) * unit
    print(f"  {rest:8.2f} ms  {rest / mean * 100:4.0f}%  Kernel and waiting")
    for (name, kind), count in functions.most_common(args.top):
        print(f"      {count * unit:7.3f} ms  {name}  ({kind})")
    sys.stdout.flush()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("tasks", nargs="+")
    parser.add_argument("--runs", type=int, default=30)
    parser.add_argument("--frequency", type=int, default=5000)
    parser.add_argument("--top", type=int, default=12, help="functions to list")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    table, kinds = build_names(ROOT / "out/ks-engine"), function_kinds()
    for task in args.tasks:
        if task in PAGES:
            continue
        samples, times, result = record(task, ["tools/bench-browser.mjs", "goose", task], args)
        # The warmup and a trial that samples memory don't count.
        each = len(times) // (args.runs + 2)
        windows = [(times[i], times[i + each - 1]) for i in range(each, each * (args.runs + 1), each)]
        report(task + " " + json.dumps(result["median"]), samples, windows, args, table, kinds)
    if set(args.tasks) & set(PAGES):
        os.environ["PAGES"] = "select"
        samples, times, _ = record("pages", ["tools/bench-comp0.mjs", "pages", "goose"], args)
        visits = [times[i:i + 7] for i in range(7, len(times), 7)]
        for task in args.tasks:
            if task in PAGES:
                report(task, samples, [(v[PAGES[task][0]], v[PAGES[task][1]]) for v in visits], args, table, kinds)


if __name__ == "__main__":
    main()
