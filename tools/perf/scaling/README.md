# Scaling runner

Finds slow operations without knowing where to look. About 700 small cases run
in Goose Surf and in Chromium. Each is timed at sizes n, 2n and 4n, and again
at 2n with unrelated content around it. The report lists what:

- **never finished**
- **grows** faster than its input
- slows down because of unrelated content (**around**)
- takes at least 5 times as long as Chromium (**slow**)

[leads.md](leads.md) holds the last confirmed ranking.

## Run it

From the project root, after `npm ci --prefix examples` and
`KS_SPLIT_BROWSER=1 bash build.sh --browser`:

```sh
node tools/perf/scaling/run.mjs                      # everything
node tools/perf/scaling/run.mjs forms cssom          # some groups
node tools/perf/scaling/run.mjs 'cssom/style.x'      # cases whose name contains this
node tools/perf/scaling/run.mjs forms --no-confirm --jobs 3   # a quick look
node tools/perf/scaling/run.mjs --list               # all cases and their surroundings
node tools/perf/scaling/run.mjs forms --all          # also print what was not flagged
```

`--md file` writes the ranking as Markdown. Raw numbers go to
`out/scaling/last.json` (`--json file` to change). `--ratio`, `--growth` and
`--around` set the thresholds (5, 1.6, 1.6). `--host` and `--chromium` choose
the browsers. `--help` prints the options.

The full run took 19 minutes on 4 CPUs: 5 to find and 14 to confirm. Prefer
groups. Most finish within a minute. `select`, `cssom`, `props`, `single` and
`forms` take one to two and a half, and `dom` about five while its cases hang.

## Read a line

```
cssom/style.x write  100  0.80 / 1.6 / 3.1  0.02 / 0.04 / 0.08  x33.0 with longhands, 53.7 ms (Chromium x1.2)
```

n is 100, so the three times are for 100, 200 and 400 writes. With nine other
declarations on the element (margin, border, font and so on), 200 writes took
53.7 ms, 33 times as long as without. In Chromium they cost 1.2 times as much. Divide by the size for
the time per operation, when the case does n operations.

`with <name>` is one of these, always at 2n:

| Name | What is added |
| --- | --- |
| `elements` | about 2,100 ordinary elements after the case |
| `rules` | 1,000 style rules that match nothing |
| `quirks` | the same page without a doctype |
| `deep` | the case sits 60 elements deep |
| `observer` | a MutationObserver on the whole document |
| `vars` | 300 custom properties on `:root` |
| `heap` | 200,000 live JavaScript objects |
| anything else | the case's own `vary` entry, such as 40 custom properties on the element |

## Add a case

Add an entry to a table in `cases/*.mjs`. A new file or group is picked up by
itself.

```js
'childElementCount': {
  setup: (n, root, h) => h.fill(root, n),       // not timed, fresh for every run
  run: (s, n, root) => root.childElementCount,  // timed; may return a promise
  expect: n => n,                               // the exact answer
},
```

- `expect` is a value or `(n, s, args) => value`. Use
  `check: (value, n, s, args) => true` when there is no single answer. One of
  the two is required.
- Layout and style are lazy in both browsers. End `run` by reading something
  that needs them, or you time nothing.
- `n` is the starting size (100). The runner doubles it until 4n takes 2 ms in
  Goose Surf. `max` stops that. Chromium runs the size Goose Surf got.
- `grow: 2` says that quadratic is right for this case. The default is 1.
- `around: [...]` replaces the group's surroundings, and
  `vary: {name: (s, n, root) => ...}` adds one of your own after `setup`.
- `args` is JSON passed as the last parameter, for cases made in a loop.
- `end: s => ...` cleans up. `paint: true` times a screenshot after `run`.
- Functions run in the page and cannot see the case file. Export helpers they
  share as `inPage`. `h` has `fill`, `style`, `flush`, `words`, `task` and
  `frame` (see `page.js`).

A wrong answer is never timed. It is listed under *No result in Goose Surf*,
or as a faulty case when Chromium gets it wrong too.

## Noise

- One sample repeats fresh setups until 5 ms of timed work, or 40 ms in total.
  Both clocks tick at 0.1 ms.
- Each cell is the median of 3 samples, taken in alternating order so drift
  does not look like growth.
- Growth needs both steps, n to 2n and 2n to 4n, to be steep. Growth and
  surroundings must also be clearly worse than in Chromium, and cost at least
  0.3 ms.
- Everything flagged runs again alone, in new browser processes, at the same
  sizes, with 5 samples. Only the kinds of flags seen both times stay. The
  numbers shown come from the rerun. The rest is listed as *gone in the rerun*.

Quick looks with `--jobs 3` are good for finding, not for quoting. Do not run
builds next to a confirmation.

## What it cannot show

- **Why** something is slow. Take the case name to a profiler.
- Work outside `run`: setup, garbage collection later on, page load, network.
- Real input. Keys and clicks from CDP are not covered, only DOM calls.
- Chromium times under about 0.02 ms, and ratios built on them. The runner
  counts Chromium as at least 0.02 ms, so such ratios are lower bounds.
  Chromium's optimizer may also remove work in tiny JavaScript loops.
- Screenshot costs hidden by the encoder. The times in `paint` cases have a
  blank page's screenshot subtracted, and vary more than the others. Their
  ratio to Chromium compares whole screenshots.
- Fixed costs. A case that is slow at every size shows only in the Chromium
  list.
- Memory.
- A size above 4n. A cliff at 100,000 items stays hidden when 4n is 3,200.
- Goose Surf hangs that depend on history. After a hang the runner tries again
  with one run per sample, and reports those times beside the hang.
