# Profiling tools

The third run starts at [RUN3.md](RUN3.md). All six tools work on `352611c` (30 December 2026). The checks that come with js and
memory pass; native, render and host were tried on their sample pages, scaling through its cases.

Start from the question you have. PAGE is an HTML file or a URL. Each tool's own README has its options and limits.

| Question | Tool | Command | Prepare |
| --- | --- | --- | --- |
| Is anything slow at all? | [scaling](scaling/README.md) | `node tools/perf/scaling/run.mjs` | ordinary build |
| Which step of a page load, change or screenshot is slow? | [render](render/README.md) | `node tools/perf/render/render.mjs PAGE` | `bash tools/perf/render/build.sh` |
| Which function in the engine is slow? | [native](native/README.md) | `node tools/perf/native/profile.mjs PAGE` | `apt-get update && apt-get install linux-tools-generic` |
| Which script function is slow, and why was it not compiled? | [js](js/README.md) | `node tools/perf/js/jsprof.mjs PAGE` | `bash tools/perf/js/build.sh` |
| What grows, is never freed, or pauses for collection? | [memory](memory/README.md) | `node tools/perf/memory/mem.mjs PAGE --action "JS"` | `bash tools/perf/memory/build.sh` |
| Is it the host, the network or the waiting between processes? | [host](host/README.md) | `node tools/perf/host/hostprof.mjs --table` | `bash tools/perf/host/build.sh` |

First run `npm ci --prefix examples` and `bash build.sh --browser` (27 s). The tools that
need their own build keep it apart, so `out/ks-serve` stays the ordinary browser. Confirm every
finding there: a profiler adds some cost of its own.

## Building and measuring this version

- `bash build.sh --browser` takes about 27 s on 4 CPUs. No C compiler and no extra packages are needed. It
  downloads the two compilers into `toolchain/` on the first run. `KS_SPLIT_BROWSER` has no effect any more.
- `out/ks-engine` and `out/ks-serve` are static programs without symbols. `LD_PRELOAD`, `nm` and `ldd` don't work on them.
- The build prints thousands of lines of "redundant `as`" warnings. Send them to a file and look for `error`.
- There is no machine-code JIT now. `es_jit.goose` is an interpreter loop for register code, so script-heavy pages are
  much slower than in the first run: `native/pages/slow-js.html` loads in 5.1 s, and it was 0.52 s then. Old numbers of
  findings that are mostly script time can't be compared.
- Started without `--engine`, `ks-serve` runs `out/ks-engine` **of the current directory**, not the one beside
  it (with `--remote-debugging-pipe` it's the one beside it). To compare two builds, pass `--engine DIR/ks-engine --assets DIR/assets`, or you measure one engine twice.
- Build one thing at a time: two builds that share `toolchain/` fail with "Text file busy".
- Each build of a tool takes 25 to 35 s. `perf` is the only package to install, and `apt-get update` must come first.
- HTTPS pages, also local ones with their own certificate, are out of reach of the tools.
- Measure alone on the machine. A build or another browser next to it changes results by tens of percent.
