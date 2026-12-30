# The third run

How the first two runs worked, for whoever leads the third. Roles: one session leads and never fixes, every other
session gets one area or one fix. The briefs are [BRIEF.md](findings/BRIEF.md) and [FIX.md](findings/FIX.md), the open
problems [OPEN.md](findings/OPEN.md), the shared checks [check/](check).

## Plan

Numbers are rows of [OPEN.md](findings/OPEN.md). All six tools work, so
there is no round for tools. Every session gets its own branch `bfw/p3-…` from `bfw/p3-base` and its own native numbers;
the highest in use is 1852.

**Round 1, 13 sessions.** Nine fix at once, four profile.

| Session | Work | Main files | Native numbers |
|---|---|---|---|
| fix-messages | 3: messages between frames, workers and sockets | `4-net.js`, `7-frames.js`, `ks_host.goose` | 2100-2119 |
| fix-layout | 7, 10, 17: the kept layout. The only session in it | `ks_layout.goose`, `ks_keep.goose`, `ks_table.goose` | 2120-2139 |
| fix-style | 8, 21: transitions, style writes | `ks_css.goose`, `ks_transition.goose`, `2-c-css-style.js` | 2140-2159 |
| fix-dom | 6, 15, 16, 22: forms, shadow roots, Tab, small calls | `ks_dom.goose`, `1-core.js`, `2-dom.js`, `3-i-forms.js`, `6-tab-order.js` | 2160-2179 |
| fix-canvas | 9, 18, 24: lines, turned pictures, PNG, opacity | `ks_canvas.goose`, `ks_stroke.goose`, `ks_png.goose`, `ks_damage.goose` | 2180-2199 |
| fix-bytes | 11, 12: large fetches, uploads, crypto | `ks_host_io.goose`, `4-net.js`, `5-crypto.js` | 2200-2219 |
| fix-crashes | the four cases that end a page | `ks_filter.goose`, `ks_paint.goose`, `ks_canvas.goose` | 2220-2239 |
| fix-language | `yield`, `ς`, `parseInt`; 20: JSON and sorting | `es_parse.goose`, `es_regex.goose`, `es_lib.goose` | 2240-2259 |
| fix-wrong | the other wrong results | `ks_web.goose`, `5-window.js`, `3-j-svg.js`, `ks_sel.goose` | 2260-2279 |
| look-playwright | 1 and the trace of 4 | profile only | 2280-2299 |
| look-editors | 2, 14 and the start of 4: typing, pasting, CKEditor | profile only | 2300-2319 |
| look-calls | 5: what libraries spend, within today's interpreter | profile only | 2320-2339 |
| look-new | what the author changed last: placed grids, video, host input and output; 13, 19, 23 | profile only | 2340-2359 |

Same files: fix-messages and fix-bytes (`4-net.js`, host), fix-canvas and fix-crashes (`ks_canvas.goose`), fix-dom, fix-style
and fix-wrong (`ks_dom.goose`, `ks_web.goose`). They are told of each other.

**Merge, test, rank again.** The leading session does this.

**Round 2, up to 8 sessions, 2400-2559.** What the profiles found, what is still worst, and what round 1 broke.

**Final check, 2 sessions.** One repeats the numbers, one the tests, both on the merged build and both hosts.

## Rounds

1. **Prepare.** `bfw/p3-base` is `main` at 352611c. `bfw/p3-kit` is that plus `tools/perf/`. The tools were repaired
   for 352611c. After a move of main, build them again; a missing anchor stops the build and names itself. One session does
   that (stop after 15 minutes a tool) and then runs the repros of [OPEN.md](findings/OPEN.md) again, so that nobody fixes what is gone.
2. **Profile.** One session an area, about an hour. Areas of the second run: automation, layout, editors, frameworks,
   DOM, calls, data, modules, media, capture, long sessions, benchmarks. Open problems with a known cause need no new
   profile: fix them from the start.
3. **Fix, first round.** One branch a problem.
4. **Merge all, test, rank again.** Then a **second fix round** on what is still worst and on what the first one broke.
5. **Final check** of everything together, then the pull requests, if asked for.

## What went well, and what did not

- Main moved several times during the second run, often in the same files. Ask what the author is working on, merge main in
  often, and offer fixes in small batches as soon as they are ready. 64 branches at the end took hours to fit together.
- Give each session its own range of native function numbers, starting above the highest in `src/`. Two branches with
  the same number merge without a conflict.
- Sessions that touch the same files need to know of each other: `ks_dom.goose`, `ks_css.goose`, `ks_layout.goose`,
  `ks_web.goose`, `1-core.js`. Only one session at a time in the kept layout.
- "Finished" from a session was wrong several times. Repeat the numbers and tests on the merged build, both hosts.
- The random layouts found what tests did not: grids in vertical text, scrolled boxes, percent heights. Run them after
  each batch, not at the end.
- Some measurements were noise. A gain or loss under 7% counts only after builds by turns, three rounds.
- After a fix, ask what got slower: small pages first.
- The third run started fixes of round 2 while round 1 still ran, as soon as a search had reported. That saved about an
  hour, and only two pairs of branches met in the same lines.
- The same build became twice as slow in some cases (Comlink) within two hours on the same machine, and Chromium did not. Compare
  only builds measured by turns, never with a table from earlier in the day.
- A build that was just written takes 3 MB more memory than one from an hour ago. Build both sides fresh for memory.
- Tests written in terms of what Chromium does can break a case of WPT that Chromium itself fails. The project keeps those, and only
  its CI runs WPT. Fetch the pages next to the change and run them before the pull request.
- The libraries that the data repros use live in `out/data-libs`. Don't replace the whole `out` folder.

## How the third run ended

14 pull requests of the run are merged (#460 to #471, #473, #534), and #459 and #472 of the author with them. On the merged build at 051896d3 the
project's own tests fail only where they fail on the main before (232 of 768 runs, most for want of the WPT checkout), of the browser checks 842 pass on the
native host and 839 on Node. #529 divides the checks of main among runners, as main had outgrown the 35 minutes of its single one.

- New tests make CI slower for everybody. 41 test files came between 352611c and 051896d3; look at the time of the jobs before adding more.
- A gain needs the exact case in its name: "sorting by a field" was sorting by a *text* field, numbers gained nothing.
- The author merges fast. Merge main into a branch right before the pull request, not an hour before.

## Checks

| Check | Command |
|---|--- |
| Browser features, both hosts | `check/features.sh DIR LOG [node]` |
| The project's own tests, both hosts | `check/tests.sh DIR OUT` |
| Random layouts against Chromium | `check/layouts.mjs`, `layouts-vertical.mjs`, `layouts-compare.py` |
| Syntax tests of test262 | `check/test262.mjs DIR OUT TEST262` |
| Merge branches, find double numbers | `check/merge.py`, `check/unique.py` |

A build takes 35 s. Of the feature checks 836 passed on the native host and 837 on Node, on main at 4c251da. The 11 or 12
others fail on main too.
