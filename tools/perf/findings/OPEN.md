# Still slow, wrong or unstable

What the second run left open, measured again for the third on `main` at 352611c, worst first by what a person would notice.
Times are ms, Goose Surf / Chromium, medians on one 4-core machine with nothing else running. That machine is faster than
the one of the second run, for both browsers: compare the ratios with older reports, not the times.
"→" names the finding (`<area>/findings.json`, id) or the text with the details.

## Time

The times below are from 352611c, before the fixes of the third run. #460 to #471, #473 and #534 are merged. They fixed 3, 6, 7, 8, 9, 11,
12, 14, 16, 17, 18, 20, 21, 22, 23 and 24 wholly or in part, a part of 5 and 13, and most of what is listed under "Crashes and wrong results".
Still as slow as before: 1 (clicks by role), 2 (CodeMirror), 4, 10, 15, 19. New findings are in `run3-new`, `run3-calls`, `run3-editors`
and `run3-playwright`. `run3/headline.mjs` measures the main cases in 15 seconds. On `main` at 051896d3, by turns with 352611c, median of three:

| Case | 352611c | 051896d3 | Chromium |
|---|---|---|---|
| 2,000 named images in a form, each read by name | 3,348 | 58.8 | 134 |
| 2,000 thin lines on a canvas | 1,860 | 145 | 17 |
| 2 s of Web Audio | 859 | 104 | 6.7 |
| SHA-256 of 16 MB | 607 | 119 | 19 |
| Theme switch, 1,000 elements with transitions | 468 | 391 | 45 |
| AES-GCM of 4 MB | 443 | 89 | 4.4 |
| 4,000 messages to a frame and back | 396 | 244 | 52 |
| classList.contains, 100,000 times | 264 | 118 | 3.7 |
| Fetch of 16 MB | 179 | 73 | 48 |
| 12 MB of JSON: read, write | 118, 70 | 80, 38 | 30, 21 |
| Positions of 400 SVG letters | 109 | 3.7 | 2.5 |
| 500 names sorted, 20 times | 20.7 | 1.9 | - |
| One cell in a table of 2,000 rows | 7.7 | 3.4 | 3.5 |
| One text beside a container query | 3.9 | 1.2 | 0.4 |

Found by the way: MP4 does not play in the build measured here (the README has OpenH264 as an optional package), and seven kinds of Web Audio nodes are missing. A page
can still end when data other than text fills its memory, such as the list of matches of 60 million characters. Making hundreds of MB with
`repeat` in one script is up to 50% slower since #534, as the memory is now collected while it runs.

| # | Problem | Times | Details |
|---|---|---|---|
| 1 | Playwright: 20 `getByRole().click()`; 20 `getByText()`; `ariaSnapshot()` of 2,000 rows | 1,324 / 667; 310 / 43; 2,815 / 421 | → all-2/README.md 5. Half of it is Playwright's own script |
| 2 | 30 keys in an editor: CodeMirror, Slate, CKEditor, Lexical, Quill | 1,253 / 132, 579 / 114, 463 / 101, 300 / 81, 267 / 66 | → editors, all-2/README.md 14 |
| 3 | 8,000 small messages: frames, Socket.IO, server-sent events; 16,000 to a worker; 200 to a worker, each answered | 761 / 128, 739 / 126, 543 / 16; 1,276 / 158; 58 / 9 | → data `data-event-cost`, `data-worker-messages` |
| 4 | CKEditor starts; a Playwright trace with snapshots | 1,041 / 198; 701 / 363 | → all-2/README.md 7 |
| 5 | Libraries that compute: a search index, a CSV file | 1,469 / 103, 328 / 36 | → bench `no-machine-code`, calls. Large, and the author decides on machine code |
| 6 | **New.** 2,000 named images are added to a form and each is read by name | 3,293 / 139 | → `run3/form-images.mjs`. The time grows with the square of the number |
| 7 | One text change among 2,000 rows with a container query, `::first-letter`, columns, an anchor, ruby, math or `foreignObject` | 14 to 16 / 0.4 | → layout `keep-unchanged-layout`, all-2/README.md 1 |
| 8 | Switching a theme on 1,000 elements with transitions | 400 / 53 | → all-2/README.md 6 |
| 9 | Canvas: thin lines, turned pictures, many shapes | 232 / 2.5, 130 / 16, 124 / 6.6 | → media `canvas-paths`, `canvas-turned-image` |
| 10 | 2,000 sections with `content-visibility: auto` | 166 / 25 | → layout `skipped-contents-laid-out`, `skipped-first-layout` |
| 11 | 16 MB: fetch, upload | 134 / 18, 158 to 215 / 38 to 55 | → all-2/README.md 12 |
| 12 | AES of 4 MB, SHA of 16 MB | 721 / 6.3, 617 / 17 | → data `data-crypto-bytes`. Raw bytes instead of base64 come next |
| 13 | A Chinese web font in 100 files | 552 / 201 | → media `font-subsets` |
| 14 | Pasting rich text; Backspace on all of it | 102 / 19; 36 / 2.7 | → editors `rich-text-paste` |
| 15 | Replacing 20 custom elements with a shadow root, beside 1,000 rows | 3.8 / 0.8 | → frameworks, `run3/shadow-replace.mjs` |
| 16 | 20 presses of Tab: `focusgroup`; one `tabindex`; an open popover | 888 / 24; 112 / 36; 82 / 28 | → all-2/README.md 15 |
| 17 | One cell changes in a table of 2,000 rows | 20 / 5.3 | → layout `table-cells-measured-again` |
| 18 | A large PNG (1,000 by 1,000) | 71 / 15 | → media `png-load` |
| 19 | A 4 MB module in 4 frames | 573 / 252 | → modules `modules-text-copied` |
| 20 | 12 MB of JSON: parse, stringify, sort with a function | 128 / 36, 109 / 25, 9.9 / 2.8 | → longrun `json-large`, bench `sort-callback` |
| 21 | 200 style writes on an element with many properties, layout read after each; positions of 400 SVG letters | 77 / –; 184 / 2.0 | → all-2/README.md 20; `scale.mjs` |
| 22 | classList.contains, dataset, getComputedStyle; small innerHTML | 2.7 / 0.03, 6.7 / 0.05, 0.7 / 0.2 µs; 22 / 1.1 µs | → dom `wrapper-objects-slow`, `small-innerhtml` |
| 23 | Web Audio, 2 s rendered | 1,021 / 8.0 | → media `audio-render` |
| 24 | Pages with opacity are not repainted in part | 5.6 / – | → capture `capture-partial`. The same page without opacity takes 1.7 |

#458 made calls through Comlink about a fifth faster (3,200 calls: 1,248 before, 953 now) and changed nothing else here by
more than the noise.

**Gone or good enough.** One text change among 2,000 rows now takes 1.9 (Chromium 0.4) on plain pages, scrolled ones, with
a dialog, a popover, a frame and `contain-intrinsic-size`. 1,000 small module files take 187 / 356, SVG noise 34 / 48.

Not measured again: the start (15 for Goose Surf, Chromium not run), `:last-child` on pages of 100 to 400 rows
(`final/README.md`, 3).

## Memory

- A page that reloads one module 400 times holds 94 MB, Chromium 58. #458 changed it by 1 MB at most. → modules `modules-hot-memory`
- 3 s after 12 MB of JSON a page holds 175 MB, Chromium 97.
- Not measured again: the node table never gets shorter; the process grows by 4 to 5 KB a page while crawling, up to 62 MiB.

## Crashes and wrong results

`node tools/perf/findings/run3/faults.mjs [CASE...] [--chromium]` shows these. All were seen on 352611c.

- The page ends: CSS `blur()` and `drop-shadow()` of 1e9 px, `text-shadow` of 1e15 px, 20,000 nested `save()` with `clip()`.
- `sendBeacon` in `pagehide` never arrives.
- `onfoo="…"` runs for a custom event `foo`. → frameworks `frameworks-custom-event-attribute`
- `window.find()` is missing. → editors `window-find`
- `yield` directly before a template literal is a syntax error.
- `/σ/i` doesn't match `ς`. `parseInt` of a long text has wrong last digits.
- `getBBox()` is wrong when a frame's document was laid out last.
- `:has(:focus:empty)` doesn't notice new text.
- An SVG file in UTF-16 loads with a width of 300 instead of 20.

Not checked again: a breakpoint in a nested function never stops; `:hover` stops at shadow borders; CSS animations and SMIL
in SVG files stand still.

Not seen any more: `structuredClone` of a sparse array and a buffer of 200 MB both work, `Error().stack` keeps its places,
`Reflect.set` through a frozen prototype answers as in Chromium. The `<img>` in a `<form>` that seemed to end a page was
slow, not a crash: row 6.
