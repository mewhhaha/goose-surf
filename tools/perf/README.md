# Profiling tools

Start from the question you have. PAGE is an HTML file or a URL. Each tool's own README has its options and limits.

| Question | Tool | Command | Prepare |
| --- | --- | --- | --- |
| Is anything slow at all? | [scaling](scaling/README.md) | `node tools/perf/scaling/run.mjs` | ordinary build |
| Which step of a page load, change or screenshot is slow? | [render](render/README.md) | `node tools/perf/render/render.mjs PAGE` | `bash tools/perf/render/build.sh` |
| Which function in the engine is slow? | [native](native/README.md) | `node tools/perf/native/profile.mjs PAGE` | `apt install linux-tools-generic llvm` |
| Which script function is slow, and why was it not compiled? | [js](js/README.md) | `node tools/perf/js/jsprof.mjs PAGE` | `bash tools/perf/js/build.sh` |
| What grows, is never freed, or pauses for collection? | [memory](memory/README.md) | `node tools/perf/memory/mem.mjs PAGE --action "JS"` | `bash tools/perf/memory/build.sh` |
| Is it the host, the network or the waiting between processes? | [host](host/README.md) | `node tools/perf/host/hostprof.mjs --table` | ordinary build |

First run `npm ci --prefix examples` and `KS_SPLIT_BROWSER=1 bash build.sh --browser`. The tools that
need their own build keep it apart, so `out/ks-serve` stays the ordinary browser. Confirm every
finding there: a profiler adds some cost of its own.
