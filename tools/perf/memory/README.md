# Memory and the collector

Shows what holds a page's memory by kind while it repeats some work, each run of
the collector with its cause and pause, and which kinds never level off. For what
stays, it names the path that holds it and the line that made it. The host process,
workers and frames have their own figures.

**On the pure Goose build.** The C probes became `probes-made.goose`. The browser is WebAssembly made native, so all
its arrays share one linear memory: the split of the process into used and unused capacity, JIT code and C heap below
no longer exists, only *linear memory*, *program* and *stack*. The rest works; `check.mjs` finds all planted leaks.
`innerHTML`, a leak in the first run, is clean now.

```sh
npm ci --prefix examples            # for playwright-core
bash tools/perf/memory/build.sh     # about 30 s, only again after a change in src/
node tools/perf/memory/mem.mjs case:innerHTML
node tools/perf/memory/mem.mjs tools/perf/memory/app.html --click '#next' --iters 40
node tools/perf/memory/mem.mjs page.html --action "document.title = 'n' + i"
node tools/perf/memory/mem.mjs page.html --reload --iters 20 --chromium
node tools/perf/memory/mem.mjs case:leakHost --why --iters 100       # also asks the host what holds what
node tools/perf/memory/mem.mjs page.html --setup "w = new Worker('w.js')" --close "w.terminate()"
node tools/perf/memory/check.mjs    # about 45 s: are the planted leaks still found?
```

`--help` lists the options. `case:all` lists the 47 ready cases in `cases.html`, and a
page can also define `window.perfAction = i => ...` itself. `--gc` prints every
collection, `--brief` only the findings, `--json FILE` everything. `--chromium`
repeats it in Chromium. Text should differ on each repeat (use `i`), or a cache can hide a leak.

`build.sh` copies the source to `out/memprof/`, adds the probes there and builds
that copy. Nothing in the checkout changes, and `out/ks-serve` stays the ordinary
build. If the engine has changed so much that a probe no longer fits,
`instrument.py` stops with the anchor it missed.

## What it does

Each part gets a new browser:

1. **As the page runs.** No interference: this gives collections and pause times.
2. **After a forced collection.** What is left is really held. Growth is judged here.
3. **Idle.** The same samples without the work. Its growth is subtracted.
4. **One task.** All repeats in one script, for the peak while nothing returns to the event loop.

Growth is reported as `GROWS` when the second half of the run still rises in at
least 70% of its steps, at 40% or more of the first half's rate. Under it are the
arrays and counts behind the growth, for instance `count: nodes detached +3.00 a repeat`.

- **Kinds** are the arrays and tables of `Es`, grouped by name. The size of an element is
  computed from the Goose source.
- **text: owner** splits the characters by who refers to them. *No known owner* means that
  none of the places the probe looks at (DOM, attributes, JavaScript values, CSS, names) refers to
  the string and the collector doesn't watch it either, so it stays forever.
- **process** is the private dirty memory of the page processes, which includes a spare one.
- **HIGH PEAK IN ONE TASK** means over 8 MiB and three times the peak when split up. Chromium often gets it too,
  because it collects late. It is a hint, not a leak.

### What holds it, and which line made it

If something grew (or with `--why`), one more pass finds out why:

```
  2 a repeat, 170 B a repeat
    held by  cache.users.get(*)
    what     1 x User, 1 x string
    made at  leakCache cases.html:21 (1 a repeat)
             User cases.html:8 (1 a repeat)
  Map grew 220 -> 620 -> 1020 entries: cache.users
```

After a warm-up it marks each object, string and node that is made in four batches with the
batch, the innermost function and line of the page and the browser function that this line called.
After a forced collection it lists what is left of *every* batch. So things made once and caches
that level off don't appear. To find the path, the build has a copy of the collector's own
tracing functions that also notes who led to what. The path is the shortest one from a root
to the outermost new thing. `[*]` is any element, `.get(*)` a map's value and `.key(*)` its key.

- **NOTHING owns it ... never freed**: no root leads to it and the collector doesn't look at it.
- **NOTHING refers to it, but the collector does not free this kind of node**: seen with document fragments.
- **window of removed frame**, or a path to one: this keeps all of the frame.
- *made at* is the line that made the string or object, which can differ from the line that leaks it:
  for `attribute` it is the `padEnd` that made the text, not `setAttribute`.
- `--why` also asks the host and the workers. Lines of the host are the start of the function in `host/` or `src/web/`.
- `--json` has all groups under `why`.

### The host process

It answers with the same figures as a page, and its collector can now be asked to run.
*Held in all, after collecting* is judged for growth (`GROWS host`). *The same without
collecting* is what it has when nobody asks. If only that rises, it is the large allowance of its
collector and not a leak: for `churnObjects` it goes from 1.5 to 4.7 MiB in 12,000 repeats while 1.3 MiB stay held.

### Workers and frames

- Each worker has a process of its own, and so do frames of another site. Their arrays are
  the kinds `workers` and `frames of other sites`, no longer added to those of the page.
- Frames of the same site share the page's process. *Documents in the page's process* gives
  objects, text and nodes for each, whether it is open or removed, and what holds a removed one.
- `--close JS` (or the page's `window.perfClose`) runs `--setup`, up to 20 repeats and the closing code three times and
  shows what is there before, while open and after closing: processes, workers, arrays, nodes, host.

### The process by its use

`linear memory`, `program` and `stack` are the private pages the process wrote to (`/proc/PID/smaps`). Kinds can add up to more,
since pages also share memory with the process they were forked from.

## What it can't show

- Paths and lines exist for objects, strings and nodes. For styles, regular expressions, scopes, images, fonts and buffers' bytes
  only the array that grew is known (the owner of a buffer is an object and does appear).
- Which array has unused capacity.
- A leak of less than one thing in 50 repeats, or fewer than 3 in a batch, isn't listed under *Why and where*. The growth itself still shows.
- With `--reload` the page's engine starts anew each time, so only the host is explained (`--why`).
- Without compiled code the tracked pass has the same allocations, but not the same speed. Things that depend on time can differ.
- Variables of the browser's own functions have no names (`variable no. 3`), and objects from the host's start are just *the host*.
  A map with only numbers in it says that it grew but not where. Above 30,000 survivors a random sample is used.
- The object counts of a frame are by its functions, nodes and holders. An object that two frames share counts for one.
- Frames of other sites have sizes but no paths.
- *No known owner* can include text held by a rare native table that the probe doesn't look at. Check the growth, not the total.
- Slow stairs. A table that doubles rarely can look level. Raise `--iters` (2000 is good for a cheap action) before
  you believe a small number in either direction: at 2400 repeats `textContent` and `eval` seem to grow, at 20,000 they level off.
  In the host, `fetch` and `history` show as `GROWS host` while they fill a cache of parsed addresses. It is emptied at 4096, so look for the fall in the table.
- Chromium only has its JS heap, node count and process size. Its text and DOM are outside the JS heap. Repeats
  there are split with messages and not timers, because it delays nested timers by 4 ms.
- With `--engine out/ks-serve` an ordinary build works too, with totals and without pauses.

## Overhead

Three runs each, median, ordinary build, probes before this pass existed, and probes now: `churnObjects` (2400 repeats) 518, 562 and 558 ms,
`innerHTMLrows` (2400) 852, 839 and 844 ms, `iframe` (400) 1001, 1025 and 1013 ms. The runs of one build differ by up to 17%, more than any of these differences.
The tracked pass runs without compiled code: `churnObjects` takes 2.4 times as long there, `innerHTMLrows` 1.6 times, `iframe` the same.
Finding the paths takes 10 to 130 ms. Its batches are cut so that the pass stays near 10 s.
Counting happens only during a sample, outside the times shown. A run takes from 2 s to about a minute.

## Checks

- `leakObjects` keeps 20 objects and 20 closures a repeat. It reports +20.00 plain objects and +20.00 functions.
- `leakText` keeps 1001 characters. It reports +2002 B, owner *JS values*. `leakNodes` keeps two nodes. It reports +160 B, which is two node records.
- `churnObjects`, `map`, `promise`, `listener` and `timer` keep nothing. Nothing is reported. In some runs of `churnObjects` the free object places
  still rise and count as growth; then nothing is listed under *Why and where*, and it says so.
- `check.mjs` runs 14 planted leaks (closure, map, list, numbers, timer, waiting function, text, nodes, frame, worker, host, two that nothing owns)
  and compares path and line, and 8 clean cases where nothing may be listed.
- `leakObjects`: 40 things a repeat under `kept[*]`, line of `leakObjects`. `frame`: 100 objects made in the frame count for the frame and not the page.
- The unmodified build gives the same growth for `attribute`: 2035 B a repeat in both.
