# What is still slow on bfw/p2-batch-13

Measured on `bfw/p2-batch-13` (99b8cc8) unless something else is said, on one 4-core Linux machine with nothing else running.
*Old main* is `bfw/p2-base`, *main* is 09c6af6, the author's main before the fixes went in. Chromium is Chrome for Testing 159.
Times are ms and medians. Single values scatter by up to 30%.

- [results.txt](results.txt): what each repro printed on this build, one run each
- [split.mjs](split.mjs): repro for entries 5 and 8

## In short

- **24 benchmark tasks and startup:** faster than Chromium on all of them, 13 to 81% of its time. Measured on `bfw/p2-new-8`,
  an earlier merge of the same fixes, 3 rounds by turns.
- **Scaling, 701 cases, one pass:** the median cell takes 17% less time than on the old main. 216 cases have a size that takes
  half the time or less.
- **Memory:** 35 MiB with one small page, main 34, old main 47. No leak found in long sessions.
- **Losses:** some script that isn't compiled well is slower than on the old main, see below. Two small layout losses against main.

## Slower than before

Old main, main and this build by turns, 5 rounds (audio 3):

| Case | old main | main | batch-13 | Repro |
|---|---|---|---|---|
| 1 million function calls | 257 | 379 | 389 | `engine/repro.mjs op-call` |
| typed array, bytes | 50 | 82 | 77 | `calls/repro.mjs typed-bytes` |
| typed array, floats | 41 | 58 | 55 | `calls/repro.mjs typed-floats` |
| a string read by index | 97 | 119 | 130 | `modules/run.mjs index` |
| audio rendering | 2,100 | 2,847 | 2,629 | `media/repro.mjs audio-render` |
| closures | 67 | 81 | 82 | `calls/repro.mjs closures` |
| an opacity change, then a size read | 0.09 | 0.13 | 0.135 | `frameworks/repro.mjs letter-paint-off` |

The loss is already there in 4b6729a, the author's first new main, without any of the fixes.
`bfw/p2-all-2`, the last build with `bfw/p2-fix-js-loop`, took 204 for the calls and 1,239 for audio, where the old main took 234
and 1,786 in the same run. Whether that branch would still help on the new main is not measured here.

Of 159 cases that looked slower in single passes, two are really slower than main (12 rounds): one class change with
`:last-child` on a page with many other elements, 100 rows, 6.7 to 9.6, and percent heights nested 32 deep, 2.1 to 2.4.

## Ranking against Chromium

By what someone notices on a normal page or in a Playwright test, not by the ratio.

| # | What | Goose | Chromium | Repro |
|---|---|---|---|---|
| 1 | Playwright: 20 `getByRole().click()`, 200 rows | 2,445 | 1,000 | `automation/steps.mjs` |
|   | 20 `getByText().count()` | 550 | 125 | |
|   | `ariaSnapshot`, 200 / 2,000 rows | 659 / 6,692 | 68 / 798 | `content/repro.mjs aria` |
| 2 | 30 keys in an editor with 300 paragraphs: CodeMirror | 1,573 | 202 | `editors/editors.mjs`, `ED=cm N=300` |
|   | Slate / CKEditor | 933 / 880 | 201 / 213 | |
|   | Quill / Lexical | 484 / 478 | 99 / 166 | |
| 3 | CKEditor loads | 1,836 | 310 | the same |
| 4 | Playwright's trace with snapshots, 10 clicks | 1,496 | 494 | `automation/trace.mjs` |
| 5 | A chat appends a message and drops the oldest, 200 messages, each time | 3.4 to 4 | 0.4 | `batch-13/split.mjs chat` |
| 6 | Libraries that compute: search index of 8,000 texts (minisearch) | 3,146 | 192 | `data/libs.mjs minisearch` |
|   | 16,000 lines of CSV (papaparse) | 626 | 67 | `data/libs.mjs papaparse` |
| 7 | One text changes beside 2,000 flex rows, on pages with a container query, `::first-letter`, columns, an anchor name, ruby, math or `foreignObject` | 24 to 45 | 0.7 to 1.4 | `all-2/keep.mjs` |
| 8 | 20 custom elements with a shadow root, each time | 4.3 to 5.4 | 0.7 to 1.2 | `batch-13/split.mjs components` |
| 9 | Theme switch, 1,000 buttons with 6 transitions | 659 | 80 | `css/run.mjs theme-transitions` |
| 10 | Socket.IO, 8,000 messages | 1,288 | 188 | `data/libs.mjs socketio-burst` |
|    | server-sent events, 8,000 | 1,073 | 32 | `data/libs.mjs sse` |
|    | Yjs over a WebSocket, 1,600 changes | 1,827 | 180 | `data/libs.mjs yjs-websocket` |
| 11 | Messages to a worker and back, 200 in turn | 137 to 167 | 13 to 16 | `network/bench.mjs worker-echo` |
|    | 16,000 at once | 2,778 to 2,969 | 224 to 271 | `network/bench.mjs worker-burst` |
| 12 | Rich text, 200 paragraphs: paste | 198 | 29 | `editors/rich-text.mjs` |
|    | Backspace on all / typing over all | 60 / 46 | 5.7 / 4.9 | |
|    | 40 times Backspace / Enter in a plain editable element | 150 / 135 | 5 / 5 | `scaling/run.mjs editing/` |
| 13 | Canvas: line chart, 20 lines | 151 | 4 | `media/repro.mjs canvas-line-chart` |
|    | 200 lines / 2,000 shapes | 592 / 427 | 6 / 15 | |
|    | 400 turned pictures | 402 | 49 | `media/repro.mjs canvas-turned-image` |
| 14 | A PNG 2,000 pixels wide | 358 | 43 | `media/repro.mjs png-load` |
| 15 | 16 MB: fetch / upload | 204 to 240 / 220 | 28 to 31 / 62 | `network/bench.mjs` |
|    | handed to a worker | 196 | 2 | |
| 16 | First layout of 2,000 `content-visibility: auto` sections | 243 | 36 | `layout/run.mjs skip-first` |
| 17 | 20 presses of Tab beside an open popover / in a focusgroup | 175 / 2,011 | 69 / 74 | `forms/tab.mjs` |
| 18 | The text of one cell changes, 2,000 rows, each time | 33 | 8.5 | `layout/run.mjs table-cell` |
| 19 | 200 writes of a style on an element with many properties | 111 to 230 | 0.1 | `scaling/run.mjs 'cssom/style' cssom/removeProperty` |
| 20 | Encryption: AES of 4 MB / SHA of 16 MB / an RSA key | 930 / 789 / 922 | 14 / 24 / 68 | `data/libs.mjs subtle-aes subtle-digest rsa-generate` |

Large but rarer: rendering audio (4,797 / 21), positions of characters in SVG text (376 / 4), 400 checkboxes clicked by script
(70 / 1.1).

### Causes

- **1 to 4, 6, 10, 11:** mostly script, the page's and the browser's own. The profiles are in
  [all-2/README.md](../all-2/README.md) and were not repeated on this build.
- **5, proven.** Taking away or inserting a row marks all that follow for new styles. Each gets a new style number with the
  same contents, so its kept box counts as changed and is laid out again. Over 400 marked elements (`style_mark`,
  `ks_dom.goose`) all styles are worked out again, and that path compares contents (`keep_begin`, `ks_keep.goose`). So 800
  messages take 1.3, less than 200. Tried on `bfw/p2-new-8`: a build that gives up after 8 elements removed one of 200 rows in 0.5 instead of 1.7 ms. It
  is an experiment and no repair: pages without a doctype got up to 3 times slower. The partial path should compare contents too.
- **7, read.** `keep_fits` (`ks_keep.goose`) turns the keeping off for the whole page.
- **8, profiled.** Script and native calls, not layout: 17% of the time is in `jit_exec` itself and 21% in `jit_run_call`. Measured on
  `bfw/p2-new-8`: an empty shadow root costs 2.1 for the 20, the same elements without one 1.1, plain elements 0.4.

## What became of the last ranking

Numbers are Goose on `bfw/p2-all-2`, then on this build, then Chromium.

| Entry there | all-2 | batch-13 | Chromium | |
|---|---|---|---|---|
| 1 kept layout: scrolled, dialog, popover, quirks | 27 to 51 | 3.4 to 4.8 | 0.7 to 1.2 | solved, other pages: 7 above |
| 2 `focus()` on a scrolling page, 800 fields | 8,938 | 803 | 199 | solved |
| 3 `:has()` rules, 20 changes | 220 | 3 | 1.5 | solved |
|   CKEditor, 30 keys | 4,670 | 880 | 213 | mostly |
| 6 theme transitions | 1,598 | 659 | 80 | better |
| 7 trace with snapshots | 1,966 | 1,496 | 494 | better |
| 8 page and frame in turn | 150 to 220 | 10 | 1.9 | solved |
| 9 table cell | 80 | 33 | 8.5 | better |
| 10 skipped sections, scrolling | 101 | 10 | 8.2 | solved |
| 11 sticky, for each step | 5.7 to 10 | 0.15 to 0.25 | 0.04 | solved |
| 13 server-sent events | 1,466 | 1,073 | 32 | a little |
| 22 animations cancelled as Svelte does, 400 | 461 | 31 | 0.2 | mostly |
| 23 radio group of 400 | 81 | 4.8 | 7.2 | solved |

Entries not named are about as they were, or in the ranking above.

## Memory

MiB for all processes, PSS. One small page: 34.8 on this build, 33.8 on main, 47.5 on the old main.
(This said 29.4 before. A forgotten process of the same build was running then and took a part of the shared memory.)

Long sessions on `bfw/p2-new-8` (`memory/life.mjs`, first and last of 6 steps):

| Use | old main | new-8 | Chromium |
|---|---|---|---|
| 3,000 views of a single-page app | 67 to 68 | 56 to 57 | 446 to 613 |
| 3,000 chat messages | 60 to 62 | 48 to 51 | 363 to 404 |
| 1,500 refreshes of a dashboard | 82 to 118 | 71 to 93 | 425 to 441 |
| 300 pages in one tab | 61 to 112 | 49 to 80 | 454 to 499 |
| 40 tabs | 60 to 125 | 49 to 117 | 446 to 1,007 |
| a table of 10,000 rows, 6 times | 140 to 154 | 140 to 141 | 756 to 1,748 |
| 200 screenshots | 75 to 102 | 61 to 74 | 409 to 398 |

What still grew after that was followed for longer. It levels off: 2,400 pages in one tab at 98, 1,200 tabs one after the other at 94,
9,000 dashboard refreshes at 96, 6,000 clicks at 78 to 85. The browser process with 6,000 frames one after the other stops at 130
(base3: 268).
