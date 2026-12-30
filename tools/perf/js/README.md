# JavaScript profiler

Prints the hottest JavaScript functions of a page or a script, in the page's
own code and in `src/web`, with file and line, self and total time and calls.
It also says how each function ran and why. Every process of the page gets its
own table: the page, frames of other sites, and dedicated, shared and service
workers. WebAssembly is split by function, and page code by line if asked.

**On the pure Goose build.** "Compiled" (`jit`) now means register code run by an interpreter loop in `es_jit.goose`, not
machine code: it is several times slower than in the first run. The hooks are not in `src/` any more; `hooks.patch`
adds them to the build's copy, and `build.sh` stops if it no longer fits. There are no `left at line` entries. With `--lines`
everything runs in the plain interpreter, so compare lines with each other and not with other runs. A C compiler is needed for
the sampler only.

Since 5cd6e63 whole trees of calls run in `jit_run_call`, which has hooks of its own. What it does natively without leaving
that loop counts for the function that called it. The profiler's build leaves out `tools/minify-js.py`, so that lines in
`src/web` are the real ones, and `--no-inline` also turns off the engine's inlining.

```sh
npm ci --prefix examples            # once
bash tools/perf/js/build.sh         # about 30 s, into out/js-profile/out
node tools/perf/js/jsprof.mjs PAGE.html        # or SCRIPT.js, or a URL
```

`build.sh` makes a second browser and leaves the ordinary one in `out/` alone.
Run it again after a change to the engine or to `src/web`.

More ways to run it (`--help` lists every option):

```sh
F=tools/perf/js/fixtures
node tools/perf/js/jsprof.mjs $F/app.html --repeat 5 --eval window.ready   # mean of 5 loads, waits for a promise
node tools/perf/js/jsprof.mjs $F/leads.js --only-after --eval "lead('classList.toggle', 5000)"
node tools/perf/js/jsprof.mjs PAGE.html --drive steps.mjs --screenshot     # export default async ({page, client}) => {…}
node tools/perf/js/jsprof.mjs PAGE.html --folded out.folded --json out.json  # speedscope.app opens .folded
node tools/perf/js/jsprof.mjs $F/lines.html --lines                        # also time by source line
node tools/perf/js/jsprof.mjs $F/workers.html --eval window.ready --process worker  # only processes whose kind, URL or name match
node tools/perf/js/check.mjs                                               # does it still print what is known? 20 s
node tools/perf/js/jsprof.mjs PAGE.html --host                             # the JavaScript in ks-serve
```

## Reading it

- **self / total ms**: time in the function itself, and with what it calls.
- **calls**: counted, not sampled. A `+` means it was also compiled into a
  caller, where calls are not counted, so there were more. `--no-inline` counts
  those too, but the code is then slower and its times are different.
- **int/jit/slow %**: how the self time splits into interpreted, compiled, and
  compiled code that waited for the VM to do something for it.
- **runs**: `interp`, `jit`, `both`, `jit2` (entered second-tier loop code), or
  `leaf` (only the VM's shortcut for tiny functions).
- **interpreted: …** gives the reason for each interpreted call: `new` from
  interpreted code, async or generator, an operation the compiler does not
  know (named), too cold, too long, or a function with an engine shortcut.
- **left at line … for X**: where compiled code handed over to the VM, and how
  often. X is a `JIT_REQ_` name in `src/es_jit.goose`. `REFILL` means that an
  arena for new objects, strings and so on was used up.
- `native 333` is a built-in, by its number in `src/es_lib.goose` or
  `src/ks_web.goose`. `native 14xx` and up include style and layout, when
  JavaScript asks for it (`rect` is `getBoundingClientRect`).

### Workers and frames

With more than one process, a list of them comes first, with the kind, URL and
name of each. A local file is served at `127.0.0.1` and at `localhost`. These
are different sites, so a page can put a frame in another process without a
second server (`fixtures/frames.html`). A frame of the same site runs in its
parent's process. It has no table, but is named under the parent's.

`copying messages` is the time in structured clone, with what it calls:
`serialize` to send, `deserialize` to receive, and how often each ran. It is
part of the JavaScript time. The message then travels as JSON through
`ks-serve`: reading it in is the row `(read a command from ks-serve)`, and the
part of `ks-serve` itself only shows with `--host`.

### WebAssembly

This engine never compiles wasm to machine code. An interpreter runs it, so all
of its time can be split by function. The names come from the name section, else
from the exports, else only the index is printed. `calls` is exact, and
`from JS` is how many came from JavaScript. `(compile wasm module N)` is the
time to read a module and translate it for the interpreter. The time spent
between the two languages, converting arguments, is printed once for each
direction.

### Lines

`--lines` prints the lines of the page's own hot functions. The time includes
built-ins and small functions compiled into that line, but not other functions
it calls. The condition and update of a compiled loop can count for a line of
its body.

## How it works

The VM and the compiled code keep a stack of running functions in shared
memory. `js-sampler`, another process, reads it every 20 µs. The page gets no
signals and makes no extra system calls. Calls and exits are plain counters.
`hooks.patch` and `instrument.py` add the hooks to the build's copy of the sources, `recorder.goose` holds the
shared memory, and `es_prof.goose` connects the two.

## Is it right?

`node tools/perf/js/check.mjs` compares the fixtures with what is known about
them, and fails if something is off. Times are from `performance.now()` in the
page, or a spin of fixed length:

| Page | Known | Printed |
| --- | --- | --- |
| `slow-page.html` | `deliberatelySlow` spins 40 ms, `lessSlow` 10 ms | 40.0 and 10.0 ms total |
| `slow-page.html` | 12345 calls of `called`, 2000 throws | the same (`--no-inline` for the first) |
| `workers.html` | dedicated worker 60 ms, shared 20 ms, service 25 ms | 60.0, 19.9, 25.0 ms |
| `workers.html` | sending took the page 117.9 ms; 45 sent, 44 received | 117.8 ms; 45 and 44 |
| `workers.html` | the worker gets 42 messages and answers each | 42 and 42; `hear` 42 calls (`--no-inline`) |
| `frames.html` | page 20 ms, frame of its site 15 ms, of another site 35 ms | 20.0, 14.9 and, under its own URL, 35.0 ms |
| `wasm.html` | `work` runs 30 ms, `sum_of_squares` 16.1 ms | 29.9 and 16.0 ms |
| `wasm.html` | reading a module of 4000 functions, 12.3 ms | 11.9 ms |
| `wasm.html` | `fib` 23864 calls, `add` 100000, 501 of `sum_of_squares` from JavaScript, 1000 of `env.note` from wasm | the same |
| `lines.html` | three lines of 10, 30 and 20 ms | 9.9, 30.0 and 20.0 ms |

Also seen, but not in `check.mjs`: `fib(24)` in `compute.js` is 150049 calls and
prints 150k. Call counts stay right when wasm traps, when JavaScript throws
through it, and with tail calls and promise integration.

## Overhead

`node tools/perf/js/overhead.mjs [--rounds N] [--pages A,B] DIR DIR…` loads the
fixtures in several builds by turns, with the sampler running for a profiler
build (`DIR+lines`: as with `--lines`). It takes about 2.3 s a round for each
build. Median of 11 rounds, ms to `window.ready`, on a 4-core cloud machine:

| Page | ordinary | profiler before workers, wasm and lines | profiler | with `--lines` |
| --- | ---: | ---: | ---: | ---: |
| article | 12.4 | 14.1 | 14.1 (+13%) | 14.5 (+17%) |
| app | 294.5 | 309.5 | 298.8 (+1%) | 306.4 (+4%) |
| compute | 68.8 | 75.8 | 76.6 (+11%) | 82.4 (+20%) |
| animation | 533.2 | 538.3 | 535.2 (+0%) | 536.3 (+1%) |
| wasm | 321.1 | 329.9 | 330.3 (+3%) | 331.6 (+3%) |
| wasm, only tiny calls | 182.0 | 192.2 | 205.7 (+13%) | 213.2 (+17%) |
| workers | 514.5 | 538.3 | 532.9 (+4%) | 535.3 (+4%) |
| frames | 77.2 | 80.6 | 78.6 (+2%) | 80.5 (+4%) |

Differences of a few percent are noise. The ordinary build has none of this: it
comes out byte for byte the same with and without it. Where tiny functions are
called very often, or a loop leaves compiled code on every step, the profiler
costs more: 1.5 times (`sort` with a small comparator) to 2 times (for-of over
a generator) in an earlier measurement. Confirm a lead by timing it in the
ordinary build. The sampler keeps one more core busy, so leave one free, and
compare times only between runs on a quiet machine.

`leads.md` lists what it found so far.

## What it cannot show

- Time is wall time while JavaScript is on the stack. If the process is
  preempted, that counts. Style, layout and painting outside JavaScript are
  not covered, only the CPU time of the whole process is printed.
- Lines are for page code only, not `src/web`. There are no columns, so
  minified code on one line stays one row.
- wasm has no split by instruction or source line, and a module's time to
  compile is only counted in the process that reads it.
- What `ks-serve` spends passing messages on is not in the `copying` time.
- `Atomics.wait` and other waits inside JavaScript count as its time.
- Up to 1 ms at the start of a new process can be missed. At most 64 documents
  in a process are named, and at most 256 processes are read.
- Fast paths inside compiled code (`push`, `Math.*`, simple DOM getters) and
  inlined functions count as their caller's own time. They are not listed.
- Functions shorter than about 20 µs need repeats to get a sensible time.
  Their call counts are exact all the same.
- Two functions with the same `src/web` line, such as a wrapper and what it
  wraps, are separate rows, and unnamed ones show as `(anonymous)`.
- `host.js` lines, printed with `--host`, are those of `out/js-profile/out/assets/host.js`.
- Every page load is a new process. `--repeat` adds them up.
  Processes of the same kind, URL and name then share a table.
- Only the clang build on Linux x86-64. Not the ahead-of-time or wasm builds.
- Stacks deeper than 256 functions keep their outer and inner halves.
