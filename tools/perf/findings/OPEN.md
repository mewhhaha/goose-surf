# Still slow, wrong or unstable

What the second run left open, worst first by what a person would notice. Times are ms, Goose Surf / Chromium, from the
last measurement of the second run on one 4-core machine. `main` has moved since: measure again before you start.
"→" names the finding (`<area>/findings.json`, id) or the text with the details.

## Time

| # | Problem | Times | Details |
|---|---|---|---|
| 1 | Playwright: 20 `getByRole().click()`, 20 `getByText()`, `ariaSnapshot()` of 2,000 rows | 2,445 / 1,000, 550 / 125, 6,692 / 798 | → all-2/README.md 5. Half of it is Playwright's own script |
| 2 | 30 keys in an editor: CodeMirror, Slate, CKEditor, Quill, Lexical | 1,573 / 202, 933 / 201, 880 / 213, 484 / 99, 478 / 166 | → editors, all-2/README.md 14 |
| 3 | CKEditor starts; a Playwright trace with snapshots | 1,836 / 310; 1,496 / 494 | → all-2/README.md 7 |
| 4 | Libraries that compute: a search index, a CSV file | 3,146 / 192, 626 / 67 | → bench `no-machine-code`, calls. Large, and the author decides |
| 5 | One text change on a page with a container query, `::first-letter`, columns, anchors, ruby or math | 24 to 45 / 1 | → layout `keep-unchanged-layout`, all-2/README.md 1 |
| 6 | 8,000 small messages: Socket.IO, server-sent events, frames; 200 to a worker | 1,288 / 188, 1,073 / 32, 1,583 / 180; 137 to 167 / 13 to 16 | → data `data-event-cost`, `data-worker-messages` |
| 7 | Replacing 20 custom elements with a shadow root | 4.3 / 0.7 | → frameworks |
| 8 | Switching a theme on elements with transitions | 659 / 80 | → all-2/README.md 6 |
| 9 | Pasting rich text | 198 / 29 | → editors `rich-text-paste` |
| 10 | Canvas: thin lines, turned pictures | 318 / 4.2, 182 / 29 | → media `canvas-paths`, `canvas-turned-image`. Trials took them to 17 and 118 |
| 11 | One cell changes in a table of 2,000 rows | 33 / 8.5 | → layout `table-cells-measured-again` |
| 12 | A PNG of 2,000 by 2,000 | 358 / 43 | → media `png-load` |
| 13 | 16 MB: fetch, upload | 204 to 240 / 28 to 31, 220 / 62 | → all-2/README.md 12 |
| 14 | 2,000 sections with `content-visibility: auto` | 243 / 36 | → layout `skipped-contents-laid-out`, `skipped-first-layout` |
| 15 | 1,000 module files; a 4 MB module in 12 frames | 1,286 / 605; 1,035 / 426 | → modules `modules-small-files`, `modules-text-copied` |
| 16 | A Chinese web font in 100 files | 1,227 / 322 | → media `font-subsets` |
| 17 | AES of 4 MB, SHA of 16 MB | 930 / 14, 789 / 24 | → data `data-crypto-bytes`. Raw bytes instead of base64 come next |
| 18 | JSON.stringify of 12 MB; sorting with a function | 312 / 33; 15.8 / 5 | → longrun `json-large`, bench `sort-callback` |
| 19 | 20 presses of Tab with an open popover | 175 / 69 | → all-2/README.md 15 |
| 20 | 200 style writes on an element with many properties | 111 to 230 / 0.1 | → all-2/README.md 20 |
| 21 | classList, dataset, getComputedStyle; small innerHTML | 21 / 0.4 µs; 49 / 1.6 µs | → dom `wrapper-objects-slow`, `small-innerhtml` |
| 22 | Pages are never repainted in part | 11 / – | → capture `capture-partial` |
| 23 | SVG noise filters; Web Audio | 204 / 100; 1,528 / 15 | → media `svg-noise`, `audio-render` |
| 24 | Start: letters drawn ahead, the saved world unpacked | 71 / 163 | → bench `startup-glyphs`, `startup-unpack`. Faster than Chromium already |

Slower since the second run: `:last-child` and a few other rules on pages of 100 to 400 rows, 0.3 to 0.6 ms (`final/README.md`, 3).

## Memory

- A page that reloads one module thousands of times ends after about 3,800 versions. → modules `modules-hot-memory`
- The node table never gets shorter, and an idle page keeps its garbage until something asks.
- The process grows by 4 to 5 KB a page while crawling, up to a level of 62 MiB.

## Crashes and wrong results

Seen during the second run and not checked again on today's `main`.

- Reading a property of an `<img>` in a `<form>` after many steps can end the page. No small case yet.
- `structuredClone` of a sparse array grows to 1 GB. A buffer of 200 MB ends the page (limit 128 MB).
- CSS `blur()` and `drop-shadow()` of 1e9 px, `text-shadow` of 1e15 px. 20,000 nested `save()` with `clip()`.
- `sendBeacon` in `pagehide` never arrives.
- `onfoo="…"` runs for a custom event `foo`. → frameworks `frameworks-custom-event-attribute`
- `window.find()` is missing. → editors `window-find`
- A breakpoint in a nested function resolves and never stops.
- `yield` directly before a template literal is a syntax error. `Error().stack` loses places after about 7 calls.
- `Reflect.set` through a frozen prototype writes. `/σ/i` doesn't match `ς`. `parseInt` of a long text has wrong last digits.
- `getBBox()` is 0 when a frame's document was laid out last.
- `:has(:focus:empty)` doesn't notice new text. `:hover` stops at shadow borders.
- CSS animations and SMIL in SVG files stand still. SVG files in UTF-16 don't load.
