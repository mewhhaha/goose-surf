#!/usr/bin/env python3
"""Count the CPU instructions that common DOM calls take in one or more builds.

  python3 tools/count-script-work.py [OUT ...] [--only TEXT] [--times 4000]
  python3 tools/count-script-work.py base/out new/out --dom --max-ratio 1.10 --json results.json

OUT contains ks-engine and assets. Use matched builds on the same host.
Counting requires perf and a CPU that allows user instruction counters.
See docs/dom-call-work.md for interpretation and limitations.
"""

import argparse
import json
import math
import os
from pathlib import Path
import re
from statistics import median
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PAGE = """<!doctype html><body><main id=main class="a b"><p id=p title=t>text</p><input id=i value=v>
<a id=a href="/x">link</a><button id=b data-k=v>button</button><select id=s><option>1<option>2</select></main>"""
# What runs once before each loop, and then what runs in it.
SETUP = """const d = document, w = window, main = d.getElementById('main'), p = d.getElementById('p'),
input = d.getElementById('i'), a = d.getElementById('a'), b = d.getElementById('b'), s = d.getElementById('s'),
nop = () => {}; let x;"""
CALLS = """
x = i | x = document | x = window | x = self | x = top | x = parent | x = globalThis.document | x = w.document
x = location | x = location.href | x = location.pathname | x = history | x = history.state | x = navigator
x = navigator.userAgent | x = customElements | x = performance | x = innerWidth | x = scrollY | x = devicePixelRatio
x = localStorage | x = localStorage.getItem('k') | x = getComputedStyle(p) | x = getSelection() | x = isSecureContext
x = d.body | x = d.head | x = d.documentElement | x = d.title | x = d.URL | x = d.readyState | x = d.activeElement
x = d.defaultView | x = d.hidden | x = d.cookie | x = d.compatMode | x = d.hasFocus() | x = d.currentScript
x = d.forms | x = d.implementation | x = d.scrollingElement | x = d.location
x = d.getElementById('p') | x = d.querySelector('#p') | x = d.querySelector('p') | x = d.querySelectorAll('p')
x = d.getElementsByTagName('p') | x = d.getElementsByClassName('a') | x = main.querySelector('p')
x = d.createElement('p') | x = d.createElementNS('http://www.w3.org/2000/svg', 'g') | x = d.createTextNode('t')
x = d.createComment('t') | x = d.createDocumentFragment() | x = d.createRange() | x = d.createEvent('Event')
x = p.nodeType | x = p.parentNode | x = p.nextSibling | x = p.nextElementSibling | x = p.firstChild | x = p.childNodes
x = p.ownerDocument | x = p.isConnected | x = p.tagName | x = p.localName | x = p.namespaceURI | x = main.children
x = p.textContent | p.textContent = 't' + (i & 1) | p.firstChild.data = 't' + (i & 1) | x = p.innerHTML
x = p.id | p.id = 'p' + (i & 1) | x = p.className | p.className = 'c' + (i & 1) | x = p.title | p.title = 't' + (i & 1)
x = p.getAttribute('title') | p.setAttribute('title', 't' + (i & 1)) | x = p.hasAttribute('title') | p.toggleAttribute('k')
x = p.attributes | x = main.classList | x = main.classList.contains('a') | main.classList.toggle('c') | x = b.dataset.k
x = p.style | p.style.color = i & 1 ? 'red' : 'blue' | p.style.setProperty('--k', i & 1 ? 'a' : 'b') | x = p.style.color
x = p.hidden | p.hidden = false | x = p.tabIndex | x = p.dir | x = p.lang | x = p.draggable | x = p.contentEditable
x = p.offsetWidth | x = p.offsetParent | x = p.scrollTop | x = p.clientWidth | x = p.getBoundingClientRect()
x = input.value | input.value = 'v' + (i & 1) | x = input.type | x = input.checked | input.checked = !(i & 1)
x = input.disabled | input.disabled = false | x = input.form | x = input.name | x = input.labels | x = a.href
x = b.disabled | x = b.type | x = s.value | x = s.selectedIndex | x = s.options | x = s.options.length
x = p.matches('p') | x = p.closest('main') | x = main.contains(p) | x = p.compareDocumentPosition(main)
x = p.cloneNode(false) | main.appendChild(p) | main.insertBefore(p, main.firstChild) | main.append(p, b)
p.remove(), main.append(p) | main.replaceChild(p, p) | x = new Event('k') | x = new CustomEvent('k', {detail: 1})
x = new MouseEvent('click', {bubbles: true}) | p.addEventListener('k', nop), p.removeEventListener('k', nop)
p.dispatchEvent(new Event('k')) | x = p.onclick | p.onclick = nop | x = new DOMRect(0, 0, 1, 1) | x = p.hasAttributes()
setTimeout(nop, 0) | requestAnimationFrame(nop) | queueMicrotask(nop) | x = performance.now() | x = new URL('/x', 'https://a.b')
"""


# Keep the zero-exit control and the wrapped getters separate. In particular,
# dividing either document or the empty loop by its step count is undefined.
DOM = [
    "x = i", "x = document", "x = window", "x = customElements", "x = location.href",
    "x = d.readyState", "focus()", "x = d.createElement('p')", "x = d.createTextNode('t')",
    "x = input.checked", "x = p.style", "x = main.classList",
]


def run_engine(out, call, times, prefix):
    # Code is compiled after a few calls, so the first ones are short.
    expression = (f"(() => {{ {SETUP} const run = n => {{ for (let i = 0; i < n; i++) {{ {call}; }} }};"
                  f"for (let k = 0; k < 20; k++) run(20); run({times}); return 'done'; }})()")
    lines = [
        {"t": "commit", "url": "https://fixture.invalid/", "html": PAGE,
         "metrics": {"width": 1280, "height": 800, "deviceScaleFactor": 1}},
        {"t": "cdp", "id": 1, "method": "Runtime.evaluate", "params": {"returnByValue": True, "expression": expression}},
    ]
    done = subprocess.run(
        [*prefix, str(out / "ks-engine"), str(out / "assets")],
        input="".join(json.dumps(line) + "\n" for line in lines), capture_output=True, text=True,
        env={**os.environ, "LC_ALL": "C"}, timeout=60)
    if done.returncode:
        raise ValueError(f"{out}: exit {done.returncode}: {done.stderr.strip()}")
    replies = (json.loads(line) for line in done.stdout.splitlines() if line.strip())
    answer = next((msg for msg in replies if msg.get("id") == 1), {})
    result = answer.get("result", {})
    if "error" in answer or "exceptionDetails" in result or result.get("result", {}).get("value") != "done":
        raise ValueError(f"{out}: evaluation failed: {answer or done.stderr}")
    return done.stderr


def count(out, call, times):
    stderr = run_engine(out, call, times, ["perf", "stat", "-x,", "-e", "instructions:u", "--"])
    # Do not silently use one PMU's share on a hybrid CPU, or a scaled count.
    rows = [line.split(",") for line in stderr.splitlines() if "instructions" in line]
    if (len(rows) != 1 or len(rows[0]) < 5 or rows[0][2] not in ("instructions", "instructions:u")
            or not rows[0][0].isdigit() or int(rows[0][0]) == 0 or float(rows[0][4]) != 100):
        raise ValueError(f"{out}: need one fully scheduled instructions:u counter: {stderr.strip()}")
    return int(rows[0][0])


def measure(outs, call, times, repeat):
    pairs = []
    for trial in range(repeat):
        # Reverse build order and vary which length goes first to limit drift.
        order = list(range(len(outs)))
        if trial % 2:
            order.reverse()
        pair = [None] * len(outs)
        for index in order:
            lengths = (times, 2 * times)
            if (trial + index) % 2:
                lengths = lengths[::-1]
            totals = {n: count(outs[index], call, n) for n in lengths}
            short, long = totals[times], totals[2 * times]
            if long <= short:
                raise ValueError(f"{outs[index]}: nonpositive instruction delta ({short}, {long}), increase --times")
            pair[index] = [short, long]
        pairs.append(pair)
    samples = [[(long - short) / times for short, long in pair] for pair in pairs]
    ratios = [row[-1] / row[0] for row in samples]
    return dict(call=call, totals=pairs, per_call=list(map(median, zip(*samples))),
                paired_ratios=ratios, ratio=median(ratios))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out", nargs="*", type=Path, default=[ROOT / "out"])
    select = parser.add_mutually_exclusive_group()
    select.add_argument("--only", default="", help="calls that contain this text")
    select.add_argument("--call", action="append", help="JavaScript to count instead of the list, can be repeated")
    select.add_argument("--dom", action="store_true", help="focused DOM regression set")
    parser.add_argument("--times", type=int, default=4000, help="subtract N calls from 2N calls")
    parser.add_argument("--repeat", type=int, help="paired rounds (default 1, or 5 with --max-ratio)")
    parser.add_argument("--max-ratio", type=float, help="fail if any median paired candidate/base ratio exceeds this")
    parser.add_argument("--json", type=Path, help="save raw short/long counts and paired results")
    args = parser.parse_args(argv)
    gate = args.max_ratio is not None
    if args.repeat is None:
        args.repeat = 5 if gate else 1
    if args.times < 1 or args.repeat < 1:
        parser.error("--times and --repeat must be positive")
    if gate and (len(args.out) != 2 or args.repeat < 3 or not math.isfinite(args.max_ratio) or args.max_ratio <= 0):
        parser.error("--max-ratio requires two builds, at least three rounds and a finite positive limit")
    calls = DOM if args.dom else args.call or [
        call.strip() for call in re.split(r" \| |\n", CALLS) if args.only in call and call.strip()]
    if not calls or not all(call.strip() for call in calls):
        parser.error("no matching calls")
    labels = [(out.resolve().parent if out.name == 'out' else out).name[-14:] for out in args.out]
    print("instructions per call".ljust(52), *(f"{name:>14}" for name in labels), "  last / first" * (len(labels) > 1))
    results = []
    failed = False
    for call in calls:
        try:
            row = measure(args.out, call, args.times, args.repeat)
        except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
            parser.error(f"{call}: {exc}")
        results.append(row)
        over = gate and row["ratio"] > args.max_ratio
        failed |= over
        change = f"{row['ratio']:14.4f}" if len(labels) > 1 else ""
        print(call.ljust(52), *(f"{v:14,.0f}" for v in row["per_call"]), change, "OVER" if over else "", flush=True)
    if args.json:
        report = dict(builds=[str(out.resolve()) for out in args.out], times=args.times, repeat=args.repeat,
                      max_ratio=args.max_ratio, results=results)
        args.json.write_text(json.dumps(report, indent=2) + "\n")
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
