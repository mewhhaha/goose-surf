# The scaling cases and the author's benchmark, measured again

Measured on 2026-12-29 at commit `1e64e64`, on a cloud machine with 4 CPUs (Xeon,
2.6 GHz) that did nothing else, next to Chromium 159. The lists are from one full run
(`node tools/perf/scaling/run.mjs --all`): 701 cases, 509 flagged, each flag
confirmed in a second pass alone on the machine. "Before" is [leads.md](../scaling/leads.md),
measured a day earlier at `78bbfb1`, with 431 flags.

## In short

- **The slowdown since leads.md is older than the fixes.** At `78bbfb1` scripts still ran as machine
  code; since the change to pure Goose they are interpreted. In the cases of leads.md the median
  time is x1.6, of which x1.19 is the machine (Chromium's own change). 174 cases are at
  least 1.5 times slower after taking that out, 232 without.
- 304 cases (these, the newly flagged ones and those without a common size) ran again in a build of `6a32e8e`,
  the last version before the fixes, which has the same interpreter. The median of now against then is x1.05.
- **One small regression is real, and it has a commit.** `ac36f98` ("Tier-2 register-IR JS JIT")
  made loops of native calls slower. #407 won part of it back. See below.
- The hang of leads.md did not occur: no case ran out of time.
- **In the author's benchmark Goose Surf is not behind on a quiet machine**: faster than Chromium on
  21 of 24 tasks, level on two, 16% slower on one (`wasmDecode`).

## The one regression

`run.mjs CASE --rounds 5` by turns, two runs a build. Times in ms.

| Build | `ranges/range deleteContents`, 400 | `dom/className write`, 3200 | `dom/isConnected`, 3200 | `dom/getAttribute`, 400 | `ranges/highlights`, 200 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `6a32e8e`, before the fixes | 60.1 | 1.2 | 2.1 | 0.87 | 3.9 |
| `57439d9`, just before | 57.4 | 1.2 | 2.2 | 0.87 | 4.1 |
| `ac36f98`, the commit | 93.1 | 2.1 | 3.1 | 1.3 | 5.5 |
| `4136c70`, #406 | 90.8 | 2.1 | 2.8 | 1.2 | 5.0 |
| `8e32b1e`, #407 | 80.8 | 1.6 | 2.4 | 1.2 | 4.5 |
| `09017c5`, now | 81.8 | 1.7 | 2.8 | 1.2 | 5.0 |

`09017c57` has the same engine, byte for byte, as `1e64e64`. The commit adds a second interpreter for hot loops
(`src/es_jit.goose`). It is not proven which part of it costs the time; that the hot loop enters it and then
makes a slower native call than the first interpreter is a guess. Per operation the loss is well below a
microsecond, except in `deleteContents` (about 60) and `highlights` (about 5).

## The 40 cases that are worst next to Chromium

Ordered by the time a user waits longer than in Chromium, for the whole case, in its worst surroundings. "Alone" is the same case
at 2n without surroundings. `longhands`: the element's inline style also sets margin, padding, border, font, background and more. `elements`, `deep`: beside many or
inside many other elements. `quirks`: a page without a doctype.

| # | Case | Size | Goose Surf | Chromium | Factor | Alone |
| ---: | --- | --- | ---: | ---: | ---: | ---: |
| 1 | `forms/focus each` | n=400 | 1945 | 56.2 | x35 | 192 |
| 2 | `ranges/selection modify by word` | n=200 elements | 444 | 0.29 | x1509 | 3.1 |
| 3 | `svg/svg char positions` | n=400 | 383 | 4.0 | x96 | 82.2 |
| 4 | `cssom/removeProperty` | n=200 longhands | 296 | 0.13 | x2372 | 8.2 |
| 5 | `events/inline handler attributes` | n=200 deep | 263 | 4.0 | x66 | 40.0 |
| 6 | `events/el.click()` | n=200 deep | 256 | 1.7 | x154 | 31.5 |
| 7 | `events/dispatch bubbling` | n=200 deep | 223 | 1.0 | x223 | 20.7 |
| 8 | `cssom/write then read computed` | n=200 longhands | 199 | 3.8 | x53 | 14.3 |
| 9 | `cssom/write then read layout` | n=200 longhands | 192 | 3.2 | x60 | 11.8 |
| 10 | `dom/live list drained by className` | n=200 quirks | 185 | 0.42 | x436 | 5.4 |
| 11 | `ranges/surroundContents` | n=400 | 192 | 18.8 | x10 | 62.4 |
| 12 | `forms/checkbox click()` | n=400 | 168 | 1.3 | x129 | 87.8 |
| 13 | `cssom/style shorthand write` | n=200 longhands | 167 | 0.11 | x1467 | 16.8 |
| 14 | `canvas/clip` | n=400 | 180 | 14.4 | x13 | 91.8 |
| 15 | `cssom/style.x write` | n=200 longhands | 150 | 0.05 | x2884 | 5.2 |
| 16 | `cssom/setProperty custom` | n=200 longhands | 149 | 0.14 | x1042 | 6.6 |
| 17 | `relayout/change one in grid dense spans` | n=100 | 134 | 3.1 | x42 | 24.7 |
| 18 | `cssom/computed enumerate` | n=8 | 134 | 4.3 | x31 | 66.5 |
| 19 | `editing/insertHTML` | n=28 | 132 | 5.2 | x25 | 68.0 |
| 20 | `dom/classList many` | n=200 | 130 | 4.1 | x32 | 27.5 |
| 21 | `events/addEventListener on many` | n=200 deep | 119 | 0.79 | x151 | 18.4 |
| 22 | `events/dispatch, listeners on other types` | n=200 deep | 116 | 0.95 | x122 | 16.7 |
| 23 | `ranges/selection modify by line` | n=1600 elements | 106 | 1.0 | x106 | 0.97 |
| 24 | `events/many listeners on one` | n=400 | 93.5 | 1.7 | x55 | 27.1 |
| 25 | `canvas/filter blur` | n=100 | 128 | 38.8 | x3 | 63.8 |
| 26 | `events/add and remove listeners` | n=400 | 90.1 | 1.0 | x90 | 24.7 |
| 27 | `events/dispatch in a deep tree` | n=20 deep | 84.1 | 0.57 | x148 | 23.6 |
| 28 | `ranges/range deleteContents` | n=400 | 83.4 | 0.88 | x94 | 23.5 |
| 29 | `editing/bold a big selection` | n=28 | 85.6 | 3.2 | x27 | 40.4 |
| 30 | `dom/classList toggle` | n=200 classes | 81.4 | 1.3 | x64 | 10.9 |
| 31 | `forms/radio group toggle` | n=400 | 85.5 | 6.5 | x13 | 22.6 |
| 32 | `geometry/scrollIntoView` | n=50 deep | 79.4 | 0.69 | x115 | 28.2 |
| 33 | `svg/attribute writes with layout` | n=200 elements | 77.9 | 0.39 | x199 | 12.6 |
| 34 | `dom/append fragment` | n=12800 observer | 81.2 | 4.4 | x18 | 1.6 |
| 35 | `cssom/insertRule then read layout` | n=20 elements | 76.9 | 5.7 | x13 | 6.5 |
| 36 | `canvas/drawImage self` | n=400 | 75.2 | 9.4 | x8 | 38.8 |
| 37 | `geometry/read layout after display toggles` | n=20 elements | 66.1 | 0.36 | x184 | 3.0 |
| 38 | `geometry/read layout after each remove` | n=20 elements | 65.4 | 0.30 | x218 | 2.3 |
| 39 | `dom/innerHTML += ` | n=80 | 63.6 | 1.9 | x33 | 16.7 |
| 40 | `geometry/read layout after each append` | n=20 elements | 61.3 | 0.50 | x123 | 1.9 |

What they have in common, read from the table and not proven with a profile:

- **Writes to an element that has many inline longhands** (4, 8, 9, 13, 15, 16): every write costs 0.7 to 1.5 ms, 10 to 36 times the same write on
  a bare element. This is the largest group with one likely cause.
- **Events in a deep tree** (5, 6, 7, 21, 22): 200 events cost 115 to 260 ms, six to eleven times as much as in a flat page.
- **Layout reads after a small change beside unrelated elements** (33, 35, 37, 38, 40): 61 to 78 ms against 0.3 to 6.
- **`focus()` on each of many controls** (1) grows with the number of controls: 1.9 s for 400.
- **Cursor movement by word or line** (2, 23) walks unrelated elements.

## New in the list

99 cases are flagged now and were not before, 21 the other way round. Nearly all the new ones are loops of plain script
(strings, arrays, typed arrays, DOM reads) that crossed x5 when the machine code went. In the build before the fixes they take about the same time.
The first 40 by factor:

| Case | n | Goose Surf at n/2n/4n | Chromium | Why |
| --- | ---: | --- | --- | --- |
| `strings/charCodeAt loop` | 400 | 0.70 / 1.5 / 2.9 | 0.01 / 0.01 / 0.03 | x116.0 Chromium at n=1600 |
| `arrays/forEach closure` | 3200 | 0.83 / 1.6 / 3.1 | 0.01 / 0.02 / 0.03 | x97.2 Chromium at n=12800 |
| `strings/s[i] loop` | 400 | 0.41 / 0.79 / 1.6 | 0.01 / 0.01 / 0.03 | x62.1 Chromium at n=1600 |
| `dom/nextElementSibling walk` | 400 | 0.63 / 1.1 / 2.3 | 0.02 / 0.04 / 0.05 | x58.0 Chromium at n=800 rules |
| `typed/sort` | 200 | 0.35 / 0.77 / 1.7 | 0.01 / 0.01 / 0.04 | x48.6 Chromium at n=800 |
| `dom/insertBefore middle` | 100 | 2.1 / 4.1 / 8.3 | 0.05 / 0.10 / 0.21 | x42.7 Chromium at n=100 |
| `strings/slice off the front` | 400 | 0.58 / 1.2 / 2.3 | 0.02 / 0.04 / 0.06 | x40.0 Chromium at n=1600 |
| `cssom/style.x read` | 100 | 0.56 / 1.0 / 2.0 | 0.02 / 0.05 / 0.08 | x1.8 with longhands, 1.8 ms (Chromium x1.1); x34.6 Chromium at n=200 longhands |
| `strings/isWellFormed` | 12800 | 0.16 / 0.36 / 0.67 | 0.00 / 0.00 / 0.00 | x33.7 Chromium at n=51200 |
| `forms/select.value write` | 100 | 3.5 / 6.3 / 11.1 | 0.13 / 0.19 / 0.34 | x32.4 Chromium at n=200 |
| `typed/sort comparator` | 200 | 0.61 / 1.4 / 2.8 | 0.02 / 0.04 / 0.10 | x32.1 Chromium at n=400 |
| `dom/attributes[i]` | 50 | 0.92 / 1.7 / 3.5 | 0.03 / 0.08 / 0.24 | x31.2 Chromium at n=50 |
| `streams/url.searchParams.set` | 25 | 1.4 / 5.0 / 19.0 | 0.07 / 0.18 / 0.62 | x30.4 Chromium at n=100 |
| `strings/substring each` | 1600 | 0.73 / 1.4 / 2.9 | 0.03 / 0.05 / 0.11 | x28.3 Chromium at n=3200 |
| `strings/indexOf each occurrence` | 1600 | 0.57 / 1.2 / 2.4 | 0.02 / 0.05 / 0.09 | x25.9 Chromium at n=3200 |
| `dom/attachShadow` | 100 | 8.5 / 15.0 / 29.5 | 0.85 / 1.5 / 2.5 | x23.7 Chromium at n=200 rules |
| `dom/previousSibling walk` | 1600 | 0.50 / 1.0 / 2.0 | 0.06 / 0.10 / 0.30 | x20.0 Chromium at n=3200 observer |
| `dom/removeChild last` | 100 | 1.3 / 2.6 / 5.1 | 0.09 / 0.16 / 0.33 | x19.0 Chromium at n=200 observer |
| `strings/lastIndexOf each` | 400 | 0.17 / 0.36 / 0.64 | 0.01 / 0.02 / 0.04 | x17.9 Chromium at n=800 |
| `objects/megamorphic keyed read` | 3200 | 0.56 / 1.2 / 2.3 | 0.04 / 0.07 / 0.15 | x17.5 Chromium at n=6400 |
| `dom/childNodes[i]` | 400 | 0.61 / 1.2 / 2.3 | 0.04 / 0.10 / 0.15 | x17.1 Chromium at n=400 |
| `strings/Intl.NumberFormat` | 100 | 0.87 / 1.9 / 3.8 | 0.09 / 0.14 / 0.23 | x16.2 Chromium at n=400 |
| `arrays/includes strings` | 800 | 0.56 / 1.1 / 2.2 | 0.05 / 0.09 / 0.14 | x16.0 Chromium at n=3200 |
| `objects/getters` | 3200 | 0.63 / 1.2 / 2.4 | 0.04 / 0.08 / 0.17 | x15.6 Chromium at n=3200 |
| `ranges/range rect per character` | 100 | 3.8 / 7.3 / 14.2 | 0.26 / 0.47 / 1.4 | x15.4 Chromium at n=200 |
| `dom/children[i] backwards` | 400 | 0.54 / 1.0 / 2.1 | 0.04 / 0.07 / 0.15 | x15.1 Chromium at n=400 |
| `objects/property read polymorphic` | 1600 | 0.93 / 1.8 / 3.7 | 0.07 / 0.15 / 0.30 | x14.3 Chromium at n=1600 |
| `strings/indexOf near miss` | 3200 | 0.87 / 1.8 / 3.7 | 0.08 / 0.13 / 0.27 | x14.1 Chromium at n=6400 |
| `streams/URLSearchParams append` | 100 | 1.4 / 3.0 / 6.3 | 0.12 / 0.23 / 0.47 | x13.3 Chromium at n=400 |
| `cssom/CSS.supports` | 100 | 0.58 / 1.2 / 2.3 | 0.04 / 0.10 / 0.18 | x13.3 Chromium at n=100 |
| `streams/ReadableStream backlog` | 100 | 1.5 / 2.9 / 6.4 | 0.19 / 0.34 / 0.50 | x12.8 Chromium at n=400 |
| `arrays/push` | 6400 | 0.53 / 1.0 / 1.9 | 0.04 / 0.11 / 0.19 | x12.6 Chromium at n=6400 |
| `objects/retain objects` | 3200 | 0.83 / 1.6 / 3.1 | 0.07 / 0.14 / 0.36 | x12.2 Chromium at n=3200 |
| `props/set fontSize` | 25 | 1.2 / 2.5 / 4.4 | 0.19 / 0.35 / 0.65 | x2.3 with elements, 5.8 ms (Chromium x1.4); x11.6 Chromium at n=50 elements |
| `ranges/edits with 100 live ranges` | 100 | 9.7 / 19.0 / 38.9 | 3.5 / 4.7 / 9.8 | x10.9 Chromium at n=200 quirks |
| `canvas/putImageData` | 100 | 2.1 / 3.9 / 6.9 | 0.39 / 0.46 / 0.66 | x10.4 Chromium at n=400 |
| `restyle/restyle .a + .t` | 50 | 1.1 / 2.0 / 3.9 | 0.20 / 0.33 / 0.64 | x10.0 Chromium at n=100 rules |
| `editing/type n characters` | 10 | 5.4 / 10.2 / 19.9 | 0.64 / 1.1 / 2.0 | x9.9 Chromium at n=40 |
| `regex/tokenizer` | 100 | 0.29 / 0.57 / 1.2 | 0.03 / 0.07 / 0.12 | x9.9 Chromium at n=400 |
| `strings/toUpperCase` | 12800 | 0.32 / 0.67 / 1.2 | 0.04 / 0.07 / 0.14 | x9.9 Chromium at n=25600 |

The others: `strings/compare long equal strings`, `collections/Map set get`, `events/postMessage burst`, `props/set filter`, `forms/select build options`, `json/stringify long string`, `dom/nextSibling walk`, `storage/localStorage get`, `arrays/find in objects`, `canvas/isPointInPath`, `ranges/selection extend`, `strings/Intl.DateTimeFormat`, `props/set position`, `props/set willChange`, `regex/compile many`, `restyle/restyle .item ~ .item`, `restyle/restyle .list .t`, `restyle/restyle .list > .item > .t`, `typed/String.fromCharCode apply`, `props/set contain`, `restyle/restyle div`, `restyle/restyle [data-i]`, `restyle/restyle div div b`, `restyle/restyle .item + .item`, `restyle/restyle .item`, `props/set textShadow`, `collections/Map object keys`, `canvas/fill one complex path`, `editing/insertText in a big editor`, `restyle/restyle [title~="y"]`, `restyle/restyle b:only-of-type`, `props/set opacity`, `arrays/sort equal keys`, `restyle/restyle :lang(en).item`, `streams/performance.mark`, `props/set clipPath`, `canvas/getImageData small`, `restyle/restyle [title*="y z"]`, `collections/WeakMap`, `geometry/getBoundingClientRect`, `restyle/restyle [title$="Z" i]`, `svg/getScreenCTM each`, `restyle/restyle :is(.a,.t)`, `props/set transform`, `restyle/restyle *`, `restyle/restyle .item:has(> .a + .t)`, `restyle/restyle .even ~ .odd .t`, `arrays/concat grows`, `restyle/restyle .item:nth-child(2n)`, `restyle/restyle .item:has(+ .item)`, `restyle/restyle .item:nth-last-of-type(2n)`, `props/set overflowX`, `restyle/restyle .item:nth-last-child(2n)`, `restyle/restyle .item.odd`, `forms/checkValidity`, `restyle/restyle :not(.item)`, `regex/exec global on a long string`, `json/parse reviver`, `layout/build inline-block`.

`objects/recursion` gives no result at 6,400 levels: Goose Surf throws at 4,093, Chromium at 11,000 to 19,000. This is the same
before the fixes. `svg/getBBox nested groups` still gives the wrong result of leads.md (0 instead of 64).

## At least 1.5 times slower than in leads.md

174 cases, after dividing by the machine factor of 1.19, at the largest size both runs share. The first 60:

| Case | Size | leads.md | `6a32e8e` | Now | Now/leads.md | Chromium now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `dom/isConnected` | 3200 | 0.15 | 2.0 | 2.8 | x18.7 | 0.10 |
| `events/add and remove listeners` | 400 | 6.2 | 83.8 | 90.1 | x14.5 | 1.0 |
| `events/many listeners on one` | 400 | 7.7 | 86.8 | 93.5 | x12.1 | 1.7 |
| `ranges/range deleteContents` | 400 | 7.1 | 57.8 | 83.4 | x11.7 | 0.88 |
| `dom/classList many` | 200 | 11.8 | 120 | 130 | x11.1 | 4.1 |
| `observers/many MutationObservers` | 100 | 3.8 | 36.1 | 41.9 | x11.0 | 0.23 |
| `typed/toBase64` | 400 | 0.20 | 1.7 | 1.9 | x9.7 | 0.00 |
| `cssom/style shorthand read` | 400 | 3.1 | 21.3 | 21.0 | x6.8 | 0.68 |
| `dom/contains` | 800 | 0.49 | 2.5 | 3.3 | x6.7 | 0.09 |
| `dom/children[i]` | 800 | 0.30 | 1.7 | 2.0 | x6.6 | 0.09 |
| `ranges/surroundContents` | 400 | 29.3 | 200 | 192 | x6.5 | 18.8 |
| `objects/many small objects` | 6400 | 0.46 | 2.8 | 2.9 | x6.4 | 0.08 |
| `dom/appendData` | 400 | 0.44 | 1.9 | 2.8 | x6.4 | 0.10 |
| `dom/dataset keys` | 200 | 5.9 | 41.5 | 37.4 | x6.3 | 0.34 |
| `events/dispatch bubbling` | 400 | 6.9 | 39.6 | 43.2 | x6.3 | 0.59 |
| `events/addEventListener on many` | 400 | 6.0 | 34.4 | 37.0 | x6.2 | 1.1 |
| `dom/XPath` | 400 | 4.8 | 23.3 | 29.5 | x6.1 | 0.27 |
| `events/dispatch in a deep tree` | 40 | 7.1 | 39.3 | 41.0 | x5.8 | 0.30 |
| `events/dispatch, listeners on other types` | 400 | 2.7 | 14.7 | 15.2 | x5.6 | 0.29 |
| `objects/structuredClone` | 400 | 1.7 | 9.2 | 9.5 | x5.6 | 0.23 |
| `ranges/highlights` | 400 | 1.9 | 7.8 | 10.0 | x5.3 | 0.32 |
| `forms/checkbox toggle` | 400 | 2.2 | 11.5 | 11.1 | x5.0 | 0.08 |
| `dom/XMLSerializer` | 400 | 2.5 | 13.2 | 12.6 | x5.0 | 0.26 |
| `forms/input.value write` | 400 | 3.8 | 17.8 | 19.0 | x5.0 | 0.33 |
| `strings/localeCompare sort` | 400 | 2.0 | 10.3 | 9.9 | x4.9 | 0.06 |
| `dom/prepend` | 400 | 1.8 | 7.8 | 8.8 | x4.9 | 0.21 |
| `dom/append` | 3200 | 0.59 | 2.1 | 2.8 | x4.7 | 1.4 |
| `json/stringify deep` | 1280 | 0.45 | 2.2 | 2.1 | x4.7 | 0.05 |
| `forms/FormData` | 400 | 2.1 | 8.3 | 9.8 | x4.7 | 0.48 |
| `dom/replaceWith each` | 400 | 3.0 | 13.0 | 14.0 | x4.7 | 0.51 |
| `typed/fill loop` | 25600 | 0.43 | 2.2 | 2.0 | x4.7 | 0.08 |
| `dom/DOMParser XML` | 400 | 3.7 | 14.7 | 17.2 | x4.6 | 0.47 |
| `dom/splitText` | 400 | 2.0 | 7.8 | 9.1 | x4.5 | 0.26 |
| `cssrules/media query flips rules` | 200 | 3.0 | 13.6 | 13.6 | x4.5 | 0.81 |
| `objects/parse big array literal` | 1600 | 0.59 | 5.6 | 2.6 | x4.5 | 0.04 |
| `ranges/textContent of a long paragraph` | 1600 | 0.58 | 1.7 | 2.6 | x4.5 | 1.2 |
| `dom/normalize` | 400 | 0.59 | 2.6 | 2.6 | x4.4 | 1.6 |
| `relayout/change one in grid dense spans` | 100 | 31.4 | 124 | 134 | x4.3 | 3.1 |
| `dom/append many args` | 800 | 0.74 | 2.7 | 3.2 | x4.3 | 0.15 |
| `strings/toLocaleString` | 400 | 1.4 | 5.2 | 5.8 | x4.1 | 0.15 |
| `cssom/setProperty custom` | 400 | 3.1 | 12.7 | 12.8 | x4.1 | 0.25 |
| `dom/dataset write` | 400 | 1.7 | 6.3 | 7.0 | x4.1 | 0.21 |
| `cssom/matchMedia` | 400 | 6.5 | 24.5 | 26.7 | x4.1 | 0.62 |
| `dom/sort rows by append` | 400 | 5.2 | 19.5 | 21.2 | x4.1 | 0.66 |
| `layout/build grid dense spans` | 100 | 3.3 | 12.5 | 13.4 | x4.1 | 1.9 |
| `dom/innerHTML += ` | 80 | 16.0 | 56.0 | 63.6 | x4.0 | 1.9 |
| `svg/svg char positions` | 400 | 103 | 418 | 383 | x3.7 | 4.0 |
| `dom/childElementCount` | 400 | 1.4 | 7.2 | 5.1 | x3.6 | 1.3 |
| `cssom/computed custom property` | 400 | 2.1 | 7.1 | 7.6 | x3.6 | 0.71 |
| `forms/checkbox click()` | 400 | 46.6 | 159 | 168 | x3.6 | 1.3 |
| `dom/importNode template` | 400 | 5.4 | 15.7 | 19.5 | x3.6 | 0.79 |
| `dom/reverse by moving` | 400 | 3.9 | 13.3 | 13.9 | x3.6 | 0.49 |
| `svg/svg text` | 400 | 0.87 | 3.8 | 3.1 | x3.6 | 0.44 |
| `cssom/removeProperty` | 400 | 4.3 | 13.9 | 15.2 | x3.5 | 0.25 |
| `dom/classList toggle` | 400 | 6.2 | 17.5 | 21.5 | x3.5 | 0.21 |
| `dom/removeChild first` | 400 | 1.6 | 5.2 | 5.5 | x3.4 | 0.32 |
| `cssom/parse one rule many declarations` | 400 | 4.4 | 20.0 | 15.0 | x3.4 | 0.01 |
| `dom/insertAdjacentHTML beforeend` | 400 | 2.5 | 7.7 | 8.5 | x3.4 | 0.41 |
| `regex/anchored trim regex` | 51200 | 0.32 | 1.4 | 1.1 | x3.3 | 0.06 |
| `dom/textContent += ` | 1600 | 0.87 | 2.2 | 2.8 | x3.3 | 3.1 |

The others: `events/CustomEvent detail` x3.3, `cssom/parse stylesheet` x3.2, `typed/DataView` x3.2, `cssom/style.x write` x3.1, `cssom/cssText write` x3.1, `forms/textarea.value append` x3.1, `svg/build with createElementNS` x3.1, `arrays/sort sorted` x3.1, `streams/crypto digest` x3.0, `forms/form.elements by index` x3.0, `geometry/scrollIntoView` x2.9, `dom/remove each` x2.9, `typed/subarray each` x2.9, `geometry/checkVisibility` x2.9, `cssom/many style elements` x2.8, `cssom/cssRules cssText` x2.8, `dom/live getElementsByClassName loop` x2.7, `props/set textDecorationLine` x2.6, `dom/TreeWalker` x2.6, `strings/indexOf miss` x2.6, `regex/class run then miss` x2.6, `workers/clone big object` x2.6, `props/set pointerEvents` x2.6, `canvas/many small strokes` x2.6, `cssom/style shorthand write` x2.5, `props/set outlineOffset` x2.5, `cssrules/keyframe animations start` x2.5, `props/set zIndex` x2.5, `events/el.click()` x2.5, `props/set clear` x2.5, `events/inline handler attributes` x2.5, `dom/innerHTML many attributes` x2.5, `props/set whiteSpaceCollapse` x2.4, `streams/ReadableStream read` x2.4, `props/set color` x2.4, `props/set cursor` x2.4, `props/set backgroundImage` x2.4, `events/postMessage round trips` x2.4, `cssrules/element.animate` x2.4, `dom/closest` x2.3, `props/set display` x2.3, `dom/assignedNodes` x2.3, `props/set float` x2.3, `observers/MutationObserver records` x2.3, `props/set visibility` x2.3, `cssrules/transitions start` x2.3, `props/set order` x2.3, `dom/getElementById missing` x2.3, `props/set fontFamily` x2.3, `props/set backgroundColor` x2.3, `props/set textAlign` x2.3, `props/set boxShadow` x2.3, `canvas/Path2D` x2.3, `dom/matches` x2.2, `props/set transitionDuration` x2.2, `geometry/scrollHeight` x2.2, `dom/custom elements` x2.2, `props/set columnCount` x2.2, `props/set flexGrow` x2.2, `props/set direction` x2.2, `props/set top` x2.2, `props/set height` x2.1, `single/one class change with .list .t` x2.1, `props/set aspectRatio` x2.1, `storage/localStorage key(i)` x2.1, `props/set listStyleType` x2.1, `props/set alignSelf` x2.1, `props/set textIndent` x2.1, `props/set boxSizing` x2.1, `streams/TransformStream pipe` x2.1, `workers/round trips` x2.1, `props/set fontWeight` x2.1, `promises/returned promise nesting` x2.1, `dom/many attributes on one` x2.1, `nested/nested flex column` x2.1, `props/set width` x2.1, `props/set verticalAlign` x2.1, `cssrules/nested rules` x2.1, `props/set animationName` x2.1, `props/set minWidth` x2.0, `props/set borderTopLeftRadius` x2.0, `props/set writingMode` x2.0, `props/set lineHeight` x2.0, `props/set gridColumnStart` x2.0, `forms/select options[i]` x2.0, `canvas/save restore` x2.0, `props/set wordBreak` x2.0, `props/set objectFit` x2.0, `props/set wordSpacing` x2.0, `dom/live list drained by className` x2.0, `props/set textTransform` x2.0, `props/set marginTop` x2.0, `props/set maxHeight` x2.0, `props/set tableLayout` x2.0, `strings/Intl.Segmenter` x2.0, `props/set fontStyle` x2.0, `canvas/one path many segments` x2.0, `props/set paddingLeft` x2.0, `props/set letterSpacing` x2.0, `dom/innerText write` x1.9, `layout/build grid auto rows` x1.9, `props/set counterIncrement` x1.9, `layout/build grid auto columns` x1.9, `canvas/arcs` x1.9, `cssom/write then read computed` x1.9, `workers/transfer buffer` x1.9, `single/one class change with b:only-of-type` x1.9, `geometry/read layout after each text change` x1.9, `single/one class change with [title$="Z" i]` x1.8, `svg/getBBox each` x1.8, `dom/className write` x1.8, `promises/async generator` x1.8, `cssom/computed enumerate` x1.8, `single/one class change with .list > .item > .t` x1.8.

31 cases ran at other sizes than before, so they are not compared: `dom/replaceChildren`, `dom/textContent read`, `dom/innerText read`, `arrays/unshift`, `regex/lazy dot`, `geometry/unrelated write keeps layout`, `ranges/selection modify by word`, `objects/add and delete same key`, `ranges/selection modify by line`, `single/one class change with :lang(en).item`, `single/one class change with .item + .item`, `single/one class change with .item ~ .item`, `single/one class change with .item:has(> .a + .t)`, `single/one class change with .item:has(.t)`, `single/one class change with .item:nth-last-of-type(2n)`, `single/one class change with .item:nth-last-child(2n)`, `dom/getAttribute`, `cssom/getComputedStyle each`, `ranges/caretRangeFromPoint`, `arrays/indexOf miss`, `editing/insertHTML`, `dom/NodeIterator`, `canvas/filter blur`, `editing/delete backwards`, `arrays/pop`, `editing/insertParagraph`, `arrays/2d grid`, `strings/s[i] loop, astral`, `strings/s[i] loop, non-ASCII`, `dom/compareDocumentPosition`, `editing/bold a big selection`.

## At least twice as fast as in leads.md

| Case | Size | leads.md | Now | Chromium now |
| --- | ---: | ---: | ---: | ---: |
| `forms/form.elements by name` | 400 | 232 | 9.7 | 0.52 |
| `forms/labels` | 400 | 264 | 13.8 | 8.2 |
| `canvas/drawImage self` | 100 | 335 | 20.6 | 3.0 |
| `streams/Headers` | 100 | 32.2 | 3.1 | 0.10 |
| `arrays/splice middle` | 400 | 4.3 | 0.42 | 0.05 |
| `select/qsa .item:nth-child(2n of .item)` | 800 | 6.1 | 0.60 | 0.23 |
| `arrays/splice delete all` | 51200 | 0.85 | 0.10 | 0.12 |
| `cssom/cssRules[i].style write` | 400 | 275 | 40.4 | 0.31 |
| `forms/disabled toggle` | 400 | 234 | 36.2 | 0.82 |
| `canvas/fillStyle parse` | 400 | 10.5 | 1.7 | 0.91 |
| `cssom/many custom properties on one` | 200 | 63.7 | 11.5 | 0.20 |
| `cssom/insertRule at 0` | 400 | 152 | 29.4 | 0.56 |
| `cssom/deleteRule` | 400 | 135 | 26.4 | 0.10 |
| `typed/float sum` | 51200 | 0.81 | 0.16 | 0.08 |
| `forms/form reset` | 400 | 233 | 49.3 | 2.3 |
| `arrays/shift queue` | 3200 | 4.4 | 0.93 | 0.12 |
| `collections/Set first element queue` | 1600 | 4.9 | 1.1 | 0.47 |
| `cssom/insertRule` | 400 | 143 | 32.6 | 0.45 |
| `forms/radio group toggle` | 400 | 291 | 85.5 | 6.5 |
| `collections/Map as LRU` | 1600 | 4.7 | 1.5 | 0.80 |
| `arrays/push and shift queue` | 1600 | 2.2 | 0.73 | 0.09 |
| `strings/for of` | 3200 | 3.2 | 1.4 | 0.08 |
| `strings/prepend` | 12800 | 2.5 | 1.3 | 0.10 |
| `strings/concat +=` | 12800 | 2.4 | 1.3 | 0.11 |
| `ranges/range cloneContents` | 400 | 6.4 | 3.6 | 0.22 |

## The author's benchmark on a quiet machine

`tools/bench-browser.mjs` with the author's settings, 12 runs a task after a warmup, by turns, one browser at a time. Goose Surf is the
median of four such rounds. Chromium ran in two builds, two rounds each: the full Chrome for Testing 159 that the other tables use, and a
headless shell, because the author measures against one. The shell on this machine is version 153 with changes by its supplier, so it is not
exactly the author's either. Milliseconds; lower is better.

| Task | Goose Surf | Chromium 159 | Headless shell | Author: Goose Surf / Chromium | Really slower? |
| --- | ---: | ---: | ---: | ---: | --- |
| `script` | 45.5 | 98.0 | 87.5 | 129 / 43.1 | no, 1.9 times faster |
| `static` | 48.4 | 96.9 | 92.5 | 102 / 58.6 | no, 1.9 times faster |
| `resize` | 49.0 | 136 | 132 | 154 / 79.9 | no, 2.7 times faster |
| `dom` | 20.7 | 23.2 | 25.0 | 43.8 / 16.0 | no, 1.1 times faster |
| `app` | 20.8 | 20.1 | 22.2 | 63.6 / 8.6 | no, level |
| `compute` | 17.0 | 20.2 | 20.3 | 40.5 / 6.4 | no, 1.2 times faster |
| `collation` | 20.8 | 22.2 | 21.2 | 43.8 / 14.7 | no, level |
| `array` | 9.3 | 37.1 | 35.6 | 26.5 / 10.3 | no, 3.8 times faster |
| `collections` | 9.1 | 52.1 | 46.0 | 37.7 / 30.6 | no, 5.1 times faster |
| `typedArrays` | 9.1 | 13.9 | 12.4 | 28.6 / 7.7 | no, 1.4 times faster |
| `typedInputs` | 9.6 | 12.4 | 11.4 | 31.4 / 6.7 | no, 1.2 times faster |
| `wasmValidation` | 4.6 | 14.6 | 13.4 | 16.3 / 7.2 | no, 2.9 times faster |
| `wasmDecode` | 14.5 | 14.1 | 12.5 | 51.7 / 7.0 | yes, x1.16 |
| `paint` | 19.0 | 65.8 | 50.5 | 55.3 / 40.0 | no, 2.7 times faster |
| `mixed` | 20.2 | 67.4 | 63.5 | 60.9 / 51.7 | no, 3.1 times faster |
| `layers` | 17.1 | 89.2 | 84.1 | 42.5 / 53.5 | no, 4.9 times faster |
| `effects` | 22.8 | 121 | 111 | 51.0 / 71.9 | no, 4.9 times faster |
| `cards` | 26.9 | 79.6 | 68.3 | 29.9 / 51.0 | no, 2.5 times faster |
| `sparse` | 14.8 | 78.3 | 67.7 | 10.7 / 50.1 | no, 4.6 times faster |
| `separated` | 15.3 | 81.2 | 68.2 | 10.0 / 51.1 | no, 4.5 times faster |
| `masks` | 17.5 | 91.0 | 85.6 | 12.5 / 66.6 | no, 4.9 times faster |
| `children` | 17.9 | 90.3 | 85.0 | 12.8 / 58.2 | no, 4.7 times faster |
| `backdrop` | 18.2 | 102 | 91.6 | 13.5 / 53.3 | no, 5.0 times faster |
| `canvas` | 8.7 | 37.9 | 33.7 | 3.5 / 32.6 | no, 3.9 times faster |

Also measured: opening the browser, a page and a PNG (`startup`) takes 110 against 249 ms (headless shell; author 466 / 189). `motion` holds 60 frames a second in both.
`stream` delivers 60.1 in both (author 38.1 / 60.0). Goose Surf used 49 to 74 MiB, Chromium 159 283 to 324.

**Why the author's table says 7 of 24.** The table compares a Goose Surf run on a Ryzen 3800X at a median load of 43.8 with saved Chromium numbers from a
faster Ryzen 7800X3D at a load of 13.4. On this slower but quiet machine Goose Surf is 2 to 4 times faster than in that table on every page and script task, while
Chromium is slower than there on every task, as the slower processor would suggest. Of the 12 tasks Chromium won in that table it keeps one, and two are level. So the author's
result is mostly an effect of the measurement. Kitesurf was not measured
here; it was the fastest on five tasks in the author's table (`wasmValidation`, `paint`, `mixed`, `layers`, `cards`), so this page does not say who is fastest of the three.

**What it does not show.** Most of these tasks are short. `compute`, `app` and the typed array tasks take 10 to 20 ms, so fixed costs of the browser may weigh
much in them (not measured). Long scripts are a different picture: a plain loop of a million rounds is x6 Chromium and a million calls x400 (see recheck.json).
