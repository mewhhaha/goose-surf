# The third run

How the first two runs worked, for whoever leads the third. Roles: one session leads and never fixes, every other
session gets one area or one fix. The briefs are [BRIEF.md](findings/BRIEF.md) and [FIX.md](findings/FIX.md), the open
problems [OPEN.md](findings/OPEN.md), the shared checks [check/](check).

## Rounds

1. **Prepare.** `bfw/p3-base` is `main`, unchanged. `bfw/p3-kit` is that plus `tools/perf/`. The tools were repaired
   for 5cd6e63. After a move of main, build them again; a missing anchor stops the build and names itself. One session does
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
