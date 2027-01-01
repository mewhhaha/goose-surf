#!/usr/bin/env python3
"""Count the CPU instructions that common DOM calls take in one or more builds.

  python3 tools/count-script-work.py [OUT ...] [--only TEXT] [--times 4000]

OUT is the `out` directory of a build, by default that of this checkout. With
several, the last column compares the last with the first. Unlike times, the
counts hardly change with the load of the machine. They need `perf` and a CPU
that lets it count instructions, which most virtual machines do not.
"""

import argparse
import json
from pathlib import Path
import re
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


def count(out, call, times):
    # Code is compiled after a few calls, so the first ones are short.
    expression = (f"(() => {{ {SETUP} const run = n => {{ for (let i = 0; i < n; i++) {{ {call}; }} }};"
                  f"for (let k = 0; k < 20; k++) run(20); run({times}); return 'done'; }})()")
    lines = [
        {"t": "commit", "url": "https://fixture.invalid/", "html": PAGE,
         "metrics": {"width": 1280, "height": 800, "deviceScaleFactor": 1}},
        {"t": "cdp", "id": 1, "method": "Runtime.evaluate", "params": {"returnByValue": True, "expression": expression}},
    ]
    done = subprocess.run(
        ["perf", "stat", "-x,", "-e", "instructions:u", "--", str(out / "ks-engine"), str(out / "assets")],
        input="".join(json.dumps(line) + "\n" for line in lines), capture_output=True, text=True)
    answer = next((json.loads(line) for line in done.stdout.splitlines() if '"id":1' in line), None)
    if not answer or answer["result"]["result"].get("value") != "done":
        sys.exit(f"{call}: {answer or done.stderr}")
    counted = re.search(r"^(\d+),[^,]*,instructions", done.stderr, re.M)
    if not counted:
        sys.exit("perf can't count instructions here:\n" + done.stderr)
    return int(counted[1])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out", nargs="*", type=Path, default=[ROOT / "out"])
    parser.add_argument("--only", default="", help="calls that contain this text")
    parser.add_argument("--call", action="append", help="JavaScript to count instead of the list, can be repeated")
    parser.add_argument("--times", type=int, default=4000, help="calls that are counted, after as many that aren't")
    args = parser.parse_args()
    calls = args.call or [call.strip() for call in re.split(r" \| |\n", CALLS) if args.only in call and call.strip()]
    print("instructions per call".ljust(52), *(f"{(out.resolve().parent if out.name == 'out' else out).name[-14:]:>14}" for out in args.out), "  last / first" * (len(args.out) > 1))
    for call in calls:
        # The same loop half as long takes away the start, the page and the
        # calls before the loop is compiled.
        each = [(count(out, call, 2 * args.times) - count(out, call, args.times)) / args.times for out in args.out]
        change = f"{each[-1] / each[0]:14.2f}" if len(each) > 1 and each[0] > 0 else ""
        print(call.ljust(52), *(f"{value:14,.0f}" for value in each), change, flush=True)


if __name__ == "__main__":
    main()
