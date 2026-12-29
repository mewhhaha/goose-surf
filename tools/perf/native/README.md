# Native CPU profiles

Samples `ks-serve`, the engine factory and the page processes with `perf` while
they run a page. Prints the hottest functions with their Goose names and
source lines, and writes folded stacks. Linux x86-64 only.

## Setup

```sh
sudo apt install linux-tools-generic llvm   # perf and llvm-symbolizer
npm ci --prefix examples                    # playwright-core
```

The packages in the main README are needed too. On Ubuntu `/usr/bin/perf` is a
wrapper that wants tools for the running kernel. The profiler looks for a real
binary in `/usr/lib/linux-tools/*/perf`, whose version need not match the
kernel. `PERF=/path/to/perf` picks another one.

The first run builds a variant with symbols in `out/perf-native`, which takes
about two minutes. It is built again only when the sources change. `out/ks-serve`
and `build.sh` are not touched.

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
1280x720`, `--freq 1999`, `--out DIR`, `--kernel` (sample system calls too),
`--stock` and `--plain` (only time the phases, with the normal build or with the
profiling build, no sampling). Options of both `profile.mjs` and `report.mjs`:
`--phase NAME`, `--proc page|factory|host`, `--top N`, `--callers REGEX`,
`--inlines`.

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
overload or generic instance. `js:slowHash@79` is JIT code of the page function
`slowHash`, which starts at character 79 of its script. `jslib:` is JIT code of
the engine's own scripts. `extern.` is the wrapper for a C function.

Times are sums over all runs. At 1999 Hz one sample is 0.5 ms. Do not read much
into a function with fewer than about 20 samples.

## How it works

- `cc` stands in for clang through `CC`. It adds `-g1` and frame pointers, keeps
  the symbols and turns off identical code folding. Optimization is the same.
- The Goose compiler names C functions by a hash. `names.mjs` compiles a marked
  copy of the sources to learn which hash belongs to which function, and writes
  a header of `#define`s, so the binaries have real symbols. `gdb` and other
  tools see them too.
- The page's sandbox forbids `/tmp/perf-PID.map`. `patch-jit.py` makes the
  copied `es_jit.c` log its code on standard error instead, and links the
  stack of a JIT fiber to that of its caller. It stops the build if `es_jit.c`
  no longer has the lines it changes.

## Limits

- Interpreted page functions show up as `es_vm.run_loop`, without their name. Only JIT
  code has JS names.
- When JIT code asks the engine for something through a fiber switch, the engine's
  work appears below `es_jit.jit_run`, not below the JS function.
- No Goose line numbers inside a function. The Goose compiler itself inlines some
  small functions, and their time counts as their caller's.
- Small runtime helpers that clang inlined, such as bounds checks, count as their
  caller's self time. `--inlines` lists them on their own.
- The kernel keeps 127 frames of a stack. Deep pages lose the outermost ones, and
  the report says how many stacks were cut. Self times are still right.
- Only CPU time. Waiting (timers, network, locks) shows only as the difference
  between wall time and CPU time of a phase.
- Kernel time is left out unless `--kernel` is given.
- About 20 of 5,100 engine functions keep their hash as a name. They are small
  compiler-made wrappers.
- `KS_PGO` and AOT builds are not supported.

## Overhead

Median wall ms of 7 pages, two rounds each, on a 4-CPU cloud machine:

| Page and phase | normal build | profiling build | while sampling |
|---|---|---|---|
| slow-js, load | 521, 533 | 543, 529 | 530, 544 |
| paint, shot | 228, 214 | 225, 221 | 221, 221 |
| layout, eval | 210, 203 | 183, 183 | 193, 194 |

So the cost is within the noise between runs, except that the layout case is
faster in the profiling build. I did not find out why. Compare speed only between builds of
the same kind.

## Checks

`pages/slow-js.html` has a function that should take nearly all of the time:
`js:slowHash` had 95% of the total. `pages/paint.html` spends 94% of its CPU time in the page's
screenshot phase, mostly in `ks_draw` and `ks_paint`. `pages/layout.html` with `reflow()`
is led by `ks_layout.break_lines`, `inl_text` and `kern_items`.
