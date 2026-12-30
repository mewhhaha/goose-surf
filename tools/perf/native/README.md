# Native CPU profiles

Samples `ks-serve`, the engine factory and the page processes with `perf` while
they run a page. Prints the hottest functions with their Goose names and
source lines, and writes folded stacks. Linux x86-64 only.

## Setup

```sh
sudo apt-get update && sudo apt-get install linux-tools-generic   # perf
npm ci --prefix examples                    # playwright-core
```

The packages in the main README are needed too. On Ubuntu `/usr/bin/perf` is a
wrapper that wants tools for the running kernel. The profiler looks for a real
binary in `/usr/lib/linux-tools/*/perf`, whose version need not match the
kernel. `PERF=/path/to/perf` picks another one.

The first run builds the browser in `out/perf-native` together with a table of
its functions, which takes about half a minute. It is built again only when the sources
change. `out/ks-serve` and `build.sh` are not touched. The programs are byte for byte
the same as in the ordinary build.

## Commands

```sh
P=tools/perf/native
node $P/profile.mjs $P/pages/slow-js.html                      # load + screenshot, 5 fresh pages
node $P/profile.mjs $P/pages/layout.html --eval 'reflow()' --phase eval
node $P/profile.mjs $P/pages/typing.mjs --phase type           # a driver module, see that file
node $P/profile.mjs http://127.0.0.1:3000/ --runs 3
node $P/profile.mjs --case splice:20000 --phase case           # a workload from cases.mjs
node $P/profile.mjs --cmd 'node tools/bench-browser.mjs goose cards'   # any existing script

# Look again at a recorded run
node $P/report.mjs out/perf-native/runs/layout-html --phase eval --callers break_lines

# Which operations scale badly? Uses the normal build in out/.
node $P/scale.mjs
CHROMIUM=/path/to/chrome node $P/scale.mjs --chromium splice qsaHas
```

Options of `profile.mjs`: `--runs N`, `--eval JS`, `--no-shot`, `--viewport
1280x720`, `--freq 999`, `--stack BYTES` (default 65000, the most), `--out DIR`, `--kernel` (sample system calls too),
`--stock` and `--plain` (only time the phases, with the normal build or with the
profiling build, no sampling). Options of both `profile.mjs` and `report.mjs`:
`--phase NAME`, `--proc page|factory|host`, `--top N`, `--callers REGEX`.

`--cmd` sets `KS_HOST`, `KS_ENGINE`, `KS_ASSETS` and `KITESURF_TEST_DEPS`. The
script has to use them and pass on standard error of `ks-serve`, as
`tools/bench-browser.mjs` does.

## Output

- Wall time of each phase, and CPU time by phase and process.
- Self time by source file.
- Functions by self time and by total time, with the source line of the function.
- `out/perf-native/runs/NAME/folded.txt`, for speedscope.app or `flamegraph.pl`,
  next to `perf.data`.

Names: `ks_layout.break_lines` is `break_lines` in `src/ks_layout.goose`. `__v2` marks another
overload, generic instance or function of the same name. `[runtime]` is what the compiler
adds: copying and filling memory, growing it, and system calls. Use `--callers '\[runtime\]'`
to see who asks for it. Functions `goose.` and others marked `stdlib/` are Goose's library.

Times are sums over all runs. At 999 Hz one sample is 1 ms. Do not read much
into a function with fewer than about 20 samples.

## How it works

- `build.sh` runs a copy of the project's `build.sh` with `goosew --wasm-names` and
  `wtime-aot --function-map`. Neither changes the code. `names.mjs` joins the two and
  looks up the source line of each function by its name.
- The compiled code has no frame pointers and no unwind table (`--debug-info` has one, but turns
  the optimizer off). So perf keeps a copy of the stack with each sample and `perfdata.mjs`
  walks it: the caller is the first word that points behind a call of the current function.

## Limits

- **Scripts have no names here.** Every page function runs inside `es_vm.run_loop` or
  `es_jit.jit_exec` and `jit_run_num`: the present JIT writes register code for an interpreter
  loop and no machine code. Use [js](../js/README.md) for the page's functions.
- No line numbers inside a function. What the compiler inlined counts as its caller's.
- `perf.data` has 65 KB for each sample, about 65 MB for a second of CPU time. Use `--runs 2` or
  `--freq 499` for long pages, or `--stack 16384` if the callers near `main` don't matter.
- When a function pointer is called, the walk trusts any call through a pointer. A wrong caller is
  possible there but rare. The report counts the stacks that don't reach `main`.
- Only CPU time. Waiting (timers, network, locks) shows only as the difference
  between wall time and CPU time of a phase.
- Kernel time is left out unless `--kernel` is given.
