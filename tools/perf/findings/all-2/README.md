# What is still slow with the merged fixes

Measured on `bfw/p2-all-2` at 4699377 (48 fix branches on top of `bfw/p2-base`), on one 4-core Linux machine with nothing
else running. "Goose" is that build, "base" is `bfw/p2-base`. Chromium is Chrome for Testing 159. Times are ms and medians
unless something else is said. Single values scatter by up to 30%, and short ones of a few ms by up to a factor of 2.

- [results.txt](results.txt): what each repro of both runs printed on this build
  (one run each; editors, downloads and the package cases of `data/libs.mjs` ran separately and are only quoted here)
- [keep.mjs](keep.mjs), [focus.mjs](focus.mjs): repros for entries 1 and 2

## Against base

Better: 19% less time in the median cell of the 701 scaling cases. 168 cases have a size that takes half the time or less.
None of the 24 benchmark tasks is slower, and memory is the same within 0.5 MiB.

Slower, all measured by turns with fresh copies of both builds:

| What | base | all-2 | Branch |
|---|---|---|---|
| layout read after each of 20 appends | 1.8 | 4.0 | keep-layout (d4b5243) |
| layout read after each of 20 removes | 2.1 | 3.2 | keep-layout (d4b5243) |
| layout read after each of 20 display changes | 3.4 | 5.0 | keep-layout (d4b5243) |
| 10 changes of inline text, 25 items | 2.2 | 3.0 | keep-layout |
| opacity written on 50 items beside other content | 3.9 | 6.7 | keep-layout (d4b5243) |
| one class change with an `:nth-child(2n)` rule | 2.3 | 3.2 to 5.5 | keep-layout (70a684f) |
| digest of 1 MiB | 1 | 1.12 to 1.25 | crypto |

The loops that got slower with the second bytecode tier have won everything back (57439d9 is the version before that tier):

| Case | 57439d9 | base | dom-loops | all-2 |
|---|---|---|---|---|
| Range.deleteContents, 400 | 94.5 | 132.9 | 105.2 | 9.4 |
| className write, 1600 | 1.05 | 1.37 | 0.96 | 0.62 |
| isConnected, 1600 | 2.02 | 2.12 | 1.72 | 0.61 |
| highlights, 400 | 14.5 | 17.2 | 15.4 | 11.2 |

`getAttribute` was in the run too, but its times are too short to tell anything.

## Ranking

By what someone notices on a real page or in a Playwright test. **Proven**: a build without the cause was measured.
**Profiled**: a CPU profile shows it. **Read**: from the source only. **Guess**: neither.

### 1. The kept layout is off on most real pages

One text changes and a height is read, beside 2,000 flex rows (`all-2/keep.mjs`):

| Page | base | Goose | Chromium |
|---|---|---|---|
| plain | 27.6 | 3.8 | 0.8 |
| scrolled | 25.5 | 28.2 | 0.7 |
| open dialog / popover | 25.0 / 28.8 | 28.7 / 27.1 | 0.8 / 0.7 |
| container query anywhere | 25.5 | 29.1 | 0.8 |
| anchor name, `::first-letter`, `contain-intrinsic-size` | 26 to 35 | 27 to 54 | 0.8 to 1.5 |
| columns, ruby, math, `foreignObject`, quirks mode | 30 to 50 | 27 to 51 | 0.7 to 0.8 |

Grows with the page. *Cause, scrolled:* **proven**. `keep_fits` (`ks_keep.goose:33`) wants `es.anchors.len == 0`, and any
scrolled box has a scroll anchor. Without that condition the scrolled page takes 3.9. That build is an experiment, not a
fix: nobody checked that its layouts are right. *The other rows:* **read**, the same function. Most of these could turn the
keeping off for one box and not for the page. Start with scrolled, dialog and popover, then container queries.

Chat and log views scroll, so they gain nothing yet: 4.3 a message in both builds (`memory/life.mjs chat`). Without the
condition the first 200 messages take 0.75 each, later ones as long as before. A second cause is not found.

### 2. Each focus() on a scrolling page styles and lays out the whole page twice

800 fields focused in turn: 8,938 against 209 (`all-2/focus.mjs`), about 11 each. n = 200 / 400 / 800: 599 / 4,309 / 8,938.
Each click into a field and each Tab pays one of them. *Cause:* **proven**. `mark_focus_change` (`ks_dom.goose`) calls
`touch_shown` as soon as there is a scroll anchor. Without that condition: 347. Again an experiment, not a checked fix.

### 3. Certain `:has()` rules restyle the whole page at every change, CKEditor among them

20 class changes on one badge beside 2,000 paragraphs, under a rule that fits nothing: 220 against 2.1 with
`.card:has(+ .c)` or `.x :has(.c)`, 3.7 with `.card:has(.c)` (`editors/has.mjs`). 30 keys in CKEditor
with 300 paragraphs: 4,670 against 252 (`editors/editors.mjs`, `ED=ck`). Grows with the page. *Cause:* **profiled**.
`has_invalidate` (`ks_dom.goose:666`) gives up when a rule has a sibling inside `:has()` or a subject without a name. In
CKEditor that caused 130 of 135 whole restyles. bfw/p2-fix-sibling-rules doesn't change it (191 and 4,794).

### 4. Quirks pages restyle and lay out everything at every change

50 writes of an unrelated `data-` attribute, each with a height read, 1,600 rows: 747 against 0.1
(`scaling/run.mjs 'geometry/unrelated write'`). With a doctype: 1.4. *Cause:* **read**. `doc_quirks` switches off the partial
ways in `ks_dom.goose:805` and `:839`, `ks_layout.goose:377` and `keep_fits`. Matters for tests that call
`page.setContent('<div>…')` without a doctype.

### 5. Playwright's role, text and aria searches

20 `getByRole().click()` beside 200 rows: 3,022 against 999. 20 `getByText`: 669 against 114. `ariaSnapshot`: 594 against 78,
and 7,300 to 8,300 against 750 with 2,000 rows (`automation/steps.mjs`, `content/repro.mjs aria`). Linear. *Cause:*
**profiled**. Two thirds is interpreted script, half of it the browser's own. Reading one property of a computed style takes
three nested getters in `2-c-css-style.js` (lines 1618, 682, 1358): 20 to 25% of an aria snapshot.

### 6. Switching a theme on elements with transitions

1,000 buttons, 6 transitions each: 1,598 against 102 (`css/run.mjs theme-transitions`). Linear. *Cause:* **profiled**. 81% is
script in `8-motion.js`: `startTransition` once and `sampleInto`, `effectNow`, `animSettle`, `passPhase` four to six times
for each transition.

### 7. Playwright's trace with snapshots

10 clicks: 1,966 against 622, and 573 against 498 without snapshots (`automation/trace.mjs`). *Cause:* **profiled**: 81% is
interpreted script, 27% of all time in property getters. Which ones is not known.

### 8. Moving between a page and its frame lays out both again

A height of the page and one of its frame, read in turn ten times while nothing changes, 1,000 rows: 150 to 220 against 2.3
(`editors/frame.mjs`). Ten reads of the page alone: 16. *Cause:* **profiled** as whole layouts (60%). That the notes only hold for one document
(`kept_doc`, `kept_shown` in `ks_keep.goose:52`) is **read**. Editors and tests inside iframes.

### 9. Tables measure all cells again when one changes

The text of one cell changes in 2,000 rows of 6: 80 a change against 11 (`layout/run.mjs table-cell`). Linear. *Cause:* **profiled**: `lay_table` 49%, in it
`cell_measure` 28%.

### 10. Content that `content-visibility: auto` skips is laid out

A page of 2,000 such sections scrolls by 300 px: 101 a frame against 11. First layout: 307 against 42 (`layout/run.mjs skip-scroll skip-first`). Linear.
*Cause:* **profiled**: `lay_lines` 59% on scrolling.

### 11. Scrolling with sticky elements places the whole page

A table with a sticky head, 2,000 rows: 10 against 0.03 for each step of 50 px. A list, 4,000 rows: 5.7 against 0.05
(`layout/run.mjs sticky-table sticky-list`). Linear. *Cause:* **profiled**: `reposition_scroll` to `place_in`, 48%.

### 12. Fetch, uploads, downloads

16 MB: fetch 345 to 418 against 38, upload 399 against 65, download 299 against 51 (`network/bench.mjs`,
`host/hostprof.mjs --table download`). Linear. *Cause:* **guess**: text and JSON between the processes, as in the first run.

### 13. Small messages: workers, frames, server-sent events

16,000 messages to a worker and back: 4,452 against 327. 8,000 events of a stream: 1,466 against 36. 8,000 messages to a frame:
1,585 against 219 (`network/bench.mjs worker-burst`, `data/libs.mjs sse frame-messages`). Linear, the stream a bit more.
*Cause:* **profiled**. Half is script in the host, half event dispatch in `1-core.js`, spread over many functions.
bfw/p2-fix-worker-bytes doesn't change it (4,378).

### 14. Rich text: deleting, replacing and pasting a selection

200 paragraphs: Backspace on all 86 against 9, paste 214 against 44, typing over all 48 against 6 (`editors/rich-text.mjs`).
30 keys in Slate 1,010 against 270, Lexical 946 against 258, Quill 526 against 169. *Cause:* **profiled** only roughly:
interpreted script and a third in native calls, no single hot function.

### 15. Tab with a positive tabindex, open popover or focusgroup

20 presses, 1,000 rows: 1,378 to 1,840 against 93 to 104. Without any of these: 121 (`forms/tab.mjs`). Linear. *Cause:*
**profiled**: `scope` in `6-tab-order.js:295` visits all 2,000 stops at each press, and `focusable` asks each one
`blocked` (25%).

### 16. Lines and shapes on a canvas

200 lines: 658 against 6.7. 2,000 shapes: 421 against 26. Line chart: 157 against 4.8 (`media/repro.mjs canvas-lines
canvas-shapes canvas-line-chart`). *Cause:* **profiled**: `cv_cover_rows` 43% and `cv_draw` itself 23%.

### 17. Turned pictures, shadows and text on a canvas

400 turned pictures: 553 against 53, **profiled**, `cv_paint` 55%. 1,000 labels: 115 against 6.7. 2,000 `measureText`: 95 against
4.7. 400 shadows: 57 against 2.4 (`media/repro.mjs canvas-turned-image`, `graphics/run.mjs canvas-text canvas-measure`,
`scaling/run.mjs canvas/shadows`). The profile of the text case is mostly script, so tracing outlines is no longer the cause.

### 18. Large PNGs

2,000 pixels wide: 438 against 50 (`media/repro.mjs png-load`). Grows with the pixels. *Cause:* **profiled**: `inflate_until`
35%, more than half of it in `bi_code`, then the filters in `png_decode`.

### 19. Screenshots of pages with large inline SVGs

A small box changes beside 12 drawings of 400 shapes: 252 against 124, with 200 shapes 85 against 123 (`media/repro.mjs svg-inline-shot`). *Cause:* **profiled**:
`segs_fill` 49%, `blend` 22%.

### 20. Inline styles with many properties

200 writes of `style.x` on an element that has many longhands: 119 to 127 against 0.1. Write then read computed, 200 deep: 145 to
284 against 5 to 24 (`scaling/run.mjs 'cssom/style.x write' 'cssom/write then read'`). Grows with the number of declarations.
*Cause:* **profiled**: `proxy_set` 57%, script in the style declaration.

### 21. Many module files

1,000 small modules: 1,797 against 824. Four frames with the same modules: 1,325 against 452. 80 `export *`: 514 against 216
(`modules/run.mjs files frames-module star`). Linear. *Cause:* **guess**: one round trip and one parse for each file.

### 22. Cancelling animations as Svelte does

400 animations, `cancel()` and `effect = null`: 461 to 496 against 0.3 (`frameworks/repro.mjs animation-effect-null`). Quadratic,
n x4 costs x15. *Cause:* **profiled**: each one goes through all the others (`8-motion.js:4331`, 79,800 calls of
`composeOne`). `cancel()` alone is linear now: 21 against 0.5.

### 23. Radio groups and checkboxes set by script

400 radios of one group: 81 against 7.2, quadratic. 400 `checkbox.click()`: 72 against 1.9, linear
(`scaling/run.mjs 'forms/radio group' 'forms/checkbox click()'`). *Cause:* **profiled** roughly: two thirds of the radio time
in the setter and its native call. That it looks through the group is a **guess**.

### 24. Encryption

AES, 4 MB encrypted and decrypted: 1,792 against 17. SHA of 16 MB: 1,480 against 27. An RSA key: 1,791 against 75 (`data/libs.mjs subtle-aes
subtle-digest rsa-generate`). *Cause, AES:* **profiled**: only about 20% is the cipher, most of the rest base64 and JSON on
the way to the host and back. The others are not profiled.

### 25. Positions of characters in SVG text

400 characters: 653 against 6.1, quadratic in both (`scaling/run.mjs 'svg/svg char positions'`). Charts that measure labels.
*Cause:* **profiled**: `svg_chars_said` lays out the whole text for each question (29%), the rest is arrays in script.

## Done in branches that are not in all-2

| Case | all-2 | Branch | Chromium | |
|---|---|---|---|---|
| `space-y-*` rules, 1,000 elements | 306 to 320 | 74 | 102 to 110 | sibling-rules |
| `:has()` toggle, 2,000 | 7.2 | 1.2 | 0.6 to 1.1 | sibling-rules |
| dense grid, 12,000 cells | 1,246 | 127 | 149 to 169 | grid-placement |
| transfer 16 MB to a worker and back | 282 | 192 | 3 | worker-bytes |

To merge by hand: sibling-rules conflicts with all-2 in `es_core.goose` and `ks_css.goose`, the newer keep-layout in
`ks_css.goose`, `ks_dom.goose` and `ks_page.goose`, host-crashes in `host/engine.mjs`. The latter two were tried with
grid-placement merged first.

## Only a machine code compiler would solve

- Number loops, calls and closures: a million calls 268 against 0.6 (Chromium from the first run).
- WebAssembly: 16 rounds of the decoder 26 against 8.8.
- Typed arrays and DataView: 200,000 bytes 38 against 0.7. Decoding a WAV: 458 against 42.
- Loops over the characters of a string: 400,000 characters 77 against 3.
- Parsers and search in script: CodeMirror 2,367 against 261 for 30 keys, papaparse 733 against 87, minisearch 2,586 against 236.
- Rendering audio offline, written in script: 3,049 against 23.

## Only a new kind of collector would solve

- Short-lived objects: three million small arrays 1,257 against 5.
- Pauses: the longest 72 to 94 on a page with 50,000 rows or 400,000 records.
- Memory of small objects: 198 bytes for one of six fields.

## The 41 findings that were open

- **Solved (15):** apps-animation-compose (1,024 to 21), apps-big-literals (125 to 45), pdf-photos (526 to 64), small-change-full-layout
  (12 to 2.5, unscrolled), intl-price (615 to 44), bigint (176 to 24, Chromium 1.8), base64 (565 to 0.6), garbage-heap (41 to 1 MiB),
  image-resample (259 to 21), motion-canvas-2x (228 to 12), motion-late-timers (562 to 511, Chromium 489), network-object-copy
  (12,845 to 297), network-idb-transaction (243 to 32), dataview (337 to 35, the rest is the interpreter),
  canvas-shadow-blur (132 to 24, no longer grows with the radius).
- **Better, still open (15):** apps-whole-page-layout (1), dom-methods-interpreted, content-aria (5), theme-transitions (6),
  trace-snapshots (7), bytes-as-text, network-bodies-as-json, network-unheard-events, network-downloads (12),
  network-worker-messages (13), network-worker-buffers, canvas-text (17), canvas-arcs (126 to 63), motion-scroll-timelines
  (68 to 20, Chromium 4), string-places (not measured by turns).
- **No better (4):** append-lays-out-all (1), tab-full-order (15), motion-opacity-repaint (14, Chromium 73), host-allowance (93 to 120
  MiB after 600 pages).
- **Compiler or collector (6):** interpreter-dispatch, interpreter-calls, wasm, gc-arrays, collection-walks-all-text,
  small-objects-large.
- **Left out (1):** HTTPS.

Of the findings of the second run, these repros did not run, as they need extra packages or another build: new-page-warmup,
frameworks-kept-names-walk, adopters-kept, attribute-values-kept, font-subsets, pdf-curves.

Numbers in brackets without a unit are entries of the ranking. The old values were measured on base, earlier the same day.
