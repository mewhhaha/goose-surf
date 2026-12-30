# Slow operations found by the scaling runner

Measured on 2026-12-28 at commit `78bbfb1`, on a cloud machine with 4 CPUs,
against Chromium 159. 701 cases ran, and 431 kept at least one flag when they
ran again alone. Every row under the four ranked headings is confirmed that
way. Causes are not known. Where this page suggests one, it says so.

Reproduce a row with `node tools/perf/scaling/run.mjs '<case name>'`.

## Start here

The numbers are times for the whole case, not per operation.

| # | What | Goose Surf | Chromium | Case |
| ---: | --- | ---: | ---: | --- |
| 1 | The engine never returns, at 100% CPU | hang | under 1 ms | `dom/replaceChildren` and others |
| 2 | Any attribute write without a doctype costs a full layout: 50 `dataset` writes with 3,200 rows | 430 ms, or 0.6 ms with a doctype | 0.1 ms | `geometry/unrelated write keeps layout` |
| 3 | 200 inline style writes on an element whose inline style also sets margin, padding, border, font, background and four more | 54 ms, or 1.6 ms on a bare element | 0.05 ms | `cssom/style.x write` |
| 4 | Every change to a stylesheet costs time for the whole sheet: 400 rules | 135 to 275 ms | 0.1 to 0.4 ms | `cssom/deleteRule`, `insertRule`, `cssRules[i].style write` |
| 5 | Layout reads after a change also pay for 2,100 unrelated elements: 20 removals | 45 ms, or 1.4 ms without them | 0.3 ms | `geometry/read layout after each remove`, all of `relayout` |
| 6 | 200 writes to `input.value` with a layout read after each, beside 2,100 elements | 468 ms, or 23 ms without them | 3.9 ms | `forms/input.value write and layout` |
| 7 | Form lookups look at every control: 400 controls | 230 to 290 ms | 0.4 to 6 ms | `forms/form.elements by name`, `disabled toggle`, `form reset`, `radio group toggle` |
| 8 | Reading every computed property of 4 elements with 300 variables on `:root` | 1,308 ms, or 37 ms without them | 2.9 ms | `cssom/computed enumerate` |
| 9 | 100 names in one `Headers` object | 32 ms | 0.1 ms | `streams/Headers` |
| 10 | `offsetTop` and `offsetParent` 60 elements deep: 200 reads | 80 to 170 ms, or 2 to 4 ms near the top | 0.2 to 0.6 ms | `geometry/offsetTop`, `offsetParent` |
| 11 | 6,400 appends while a MutationObserver watches the document | 44 ms, or 0.9 ms without it | 3.5 ms | `dom/append` |
| 12 | Drawing a 200 × 200 canvas onto itself 100 times | 335 ms | 2.5 ms | `canvas/drawImage self` |
| 13 | 20 cursor moves by word beside 2,100 elements | 146 ms, or 0.7 ms without them | 2.3 ms | `ranges/selection modify by word` |
| 14 | 200 custom properties on one element | 64 ms | 0.2 ms | `cssom/many custom properties on one` |

Two cliffs are easy to miss in the tables. A read through a prototype chain
is free at 40 levels and costs 2 µs at 80 (`objects/deep prototype chain read`).
Deleting a key from an object with 1,000 keys costs 110 times as much as from
a small one (`objects/add and delete same key`).

### About the hang

One engine thread loops at the same few addresses and never returns. The run
hits it in 8 confirmed cases, and `dom/replaceChildren` hung in every run on
this machine. These cases build and clear a few hundred nodes many times.

- It needs that history. A plain loop of the same calls ran 700 to 4,500 times
  without a hang.
- Changing the ids, the classes, the length of the stylesheet or the order of
  the samples made it go away. The named surroundings (`rules`) are where the
  loop stopped, and probably not the cause.
- That pattern suggests node storage being reused, or the garbage collector.
  This is a guess. The build has no readable function names, so the loop has
  not been traced to source.
- Which cases hang varies between full runs. `props/set fontWeight`,
  `dom/insertBefore middle` and `cssom/computed custom property` hung in the
  rerun only, so they are not in the table.
- `dom/textContent read` and `dom/innerText read` hang before they can be timed
  at a useful size. Their times say nothing.

### Read these with care

- `observer` rows: the cases do not give the observer a turn between runs, so
  its records pile up. Chromium has the same pile. The cost may come from the
  length of the queue.
- JavaScript rows under *At least x5* compare with Chromium's optimizer, which
  may remove part of a tiny loop. The largest ratios there rest on Chromium
  times below 0.02 ms. The growth rows are safer leads.
- `regex/class run then miss` is quadratic by nature. Chromium probably proves
  early that `!` is missing.

### Wrong result

`svg/getBBox nested groups`: `svg.getBBox()` ignores the transforms of nested
groups. Goose Surf gives x = 0 for 64 groups that each move by 1, and Chromium
gives 64. This is a correctness bug, so the case has no time.

## Never finished (8)

| Case | n | Goose ms at n / 2n / 4n | Chromium ms | Why |
| --- | ---: | ---: | ---: | --- |
| `cssrules/generated content and counters` | 50 | 0.50 / 0.90 / 1.8 | 0.63 / 1.2 / 2.5 | no answer in 8 s at n=100 rules |
| `dom/replaceChildren` | 100 | - / - / - | 0.11 / 0.20 / 0.42 | no answer in 8 s at n=200 rules |
| `dom/replaceWith each` | 100 | 0.90 / 1.8 / 3.0 | 0.13 / 0.26 / 0.48 | no answer in 8 s at n=200 rules |
| `dom/reverse by moving` | 100 | 0.80 / 1.6 / 3.9 | 0.13 / 0.25 / 0.46 | no answer in 8 s at n=200 rules |
| `dom/children[i]` | 200 | 0.10 / 0.10 / 0.30 | 0.03 / 0.05 / 0.06 | no answer in 8 s at n=800 |
| `dom/children[i] while writing` | 100 | 0.60 / 1.3 / 2.4 | 0.03 / 0.08 / 0.20 | no answer in 8 s at n=200 |
| `dom/textContent read` | 100 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.02 | no answer in 8 s at n=400 |
| `dom/innerText read` | 100 | 0.10 / 0.10 / 0.10 | 0.06 / 0.09 / 0.20 | no answer in 8 s at n=400 |

## Grows faster than its input (28)

| Case | n | Goose ms at n / 2n / 4n | Chromium ms | Why |
| --- | ---: | ---: | ---: | --- |
| `objects/parse big script` | 400 | 0.17 / 0.73 / 7.7 | 0.01 / 0.01 / 0.02 | n x4 costs x46.2 (Chromium x3.9) |
| `cssom/many custom properties on one` | 50 | 1.6 / 14.3 / 63.7 | 0.04 / 0.07 / 0.16 | n x4 costs x38.6 (Chromium x4.5) |
| `streams/Headers` | 25 | 0.93 / 4.8 / 32.2 | 0.02 / 0.04 / 0.10 | n x4 costs x34.5 (Chromium x4.5) |
| `objects/parse big array literal` | 800 | 0.24 / 0.59 / 6.2 | 0.01 / 0.02 / 0.07 | n x4 costs x25.5 (Chromium x5.1) |
| `select/qsa :only-child` | 400 | 0.29 / 1.3 / 5.6 | 0.03 / 0.06 / 0.20 | n x4 costs x19.6 (Chromium x6.0) |
| `select/qsa :first-child` | 400 | 0.30 / 1.3 / 5.8 | 0.02 / 0.06 / 0.10 | n x4 costs x19.3 (Chromium x4.5) |
| `arrays/unshift` | 3200 | 0.52 / 1.9 / 10.0 | 0.30 / 0.98 / 3.7 | n x4 costs x19.2 (Chromium x12.3) |
| `select/qsa :last-child` | 200 | 0.17 / 0.53 / 3.0 | 0.02 / 0.03 / 0.06 | n x4 costs x18.0 (Chromium x3.2) |
| `forms/form.elements by name` | 100 | 15.2 / 58.7 / 232 | 0.09 / 0.20 / 0.39 | n x4 costs x15.3 (Chromium x4.1) |
| `regex/lazy dot` | 200 | 0.29 / 1.1 / 4.5 | 0.00 / 0.01 / 0.01 | n x4 costs x15.1 (Chromium x3.1) |
| `forms/fieldset disabled` | 200 | 0.21 / 0.66 / 3.1 | 0.16 / 0.28 / 0.52 | n x4 costs x14.4 (Chromium x3.2) |
| `cssom/cssRules[i].style write` | 100 | 19.2 / 70.6 / 275 | 0.07 / 0.15 / 0.27 | n x4 costs x14.3 (Chromium x3.8) |
| `objects/add many keys` | 800 | 0.14 / 0.80 / 1.9 | 0.08 / 0.31 / 0.69 | n x4 costs x14.0 (Chromium x8.1) |
| `forms/disabled toggle` | 100 | 16.9 / 60.7 / 234 | 0.18 / 0.35 / 0.57 | n x4 costs x13.8 (Chromium x3.2) |
| `cssom/deleteRule` | 100 | 10.0 / 35.9 / 135 | 0.02 / 0.03 / 0.09 | n x4 costs x13.5 (Chromium x5.1) |
| `cssom/insertRule at 0` | 100 | 11.3 / 39.2 / 152 | 0.08 / 0.17 / 0.37 | n x4 costs x13.4 (Chromium x4.4) |
| `forms/form reset` | 100 | 17.5 / 63.0 / 233 | 0.32 / 0.76 / 1.4 | n x4 costs x13.3 (Chromium x4.2) |
| `cssom/insertRule` | 100 | 10.8 / 37.8 / 143 | 0.09 / 0.18 / 0.36 | n x4 costs x13.3 (Chromium x4.1) |
| `select/qsa .item:nth-child(2n of .item)` | 200 | 0.50 / 1.7 / 6.1 | 0.06 / 0.09 / 0.16 | n x4 costs x12.2 (Chromium x2.8) |
| `arrays/splice middle` | 100 | 0.35 / 1.2 / 4.3 | 0.01 / 0.01 / 0.03 | n x4 costs x12.2 (Chromium x4.0) |
| `ranges/range toString` | 100 | 0.35 / 1.1 / 3.9 | 0.02 / 0.02 / 0.03 | n x4 costs x10.9 (Chromium x1.9) |
| `arrays/shift queue` | 800 | 0.46 / 1.4 / 4.4 | 0.03 / 0.06 / 0.12 | n x4 costs x9.5 (Chromium x4.5) |
| `ranges/range cloneContents` | 100 | 0.69 / 1.9 / 6.4 | 0.05 / 0.09 / 0.19 | n x4 costs x9.3 (Chromium x3.8) |
| `arrays/push and shift queue` | 400 | 0.24 / 0.71 / 2.2 | 0.02 / 0.04 / 0.07 | n x4 costs x9.2 (Chromium x3.8) |
| `cssom/replaceSync` | 100 | 0.45 / 1.3 / 4.0 | 0.03 / 0.07 / 0.13 | n x4 costs x8.9 (Chromium x3.8) |
| `ranges/range deleteContents` | 100 | 0.81 / 2.2 / 7.1 | 0.22 / 0.39 / 0.77 | n x4 costs x8.7 (Chromium x3.5) |
| `observers/many MutationObservers` | 25 | 0.53 / 1.3 / 3.8 | 0.05 / 0.10 / 0.25 | n x4 costs x7.1 (Chromium x4.8) |
| `ranges/surroundContents` | 100 | 4.3 / 10.4 / 29.3 | 6.0 / 13.1 / 23.2 | n x4 costs x6.8 (Chromium x3.9) |

## Slower because of unrelated content (186)

| Case | n | Goose ms at n / 2n / 4n | Chromium ms | Why |
| --- | ---: | ---: | ---: | --- |
| `geometry/unrelated write keeps layout` | 1600 | 0.60 / 0.63 / 0.60 | 0.08 / 0.05 / 0.00 | x679.1 with quirks, 430.1 ms (Chromium x2.0) |
| `ranges/selection modify by word` | 12800 | 0.69 / 0.70 / 0.75 | 2.9 / 5.0 / 9.8 | x208.4 with elements, 145.9 ms (Chromium x0.5) |
| `objects/add and delete same key` | 12800 | 0.41 / 0.81 / 1.7 | 0.60 / 1.1 / 2.2 | x110.4 with bigobject, 89.9 ms (Chromium x0.9) |
| `ranges/selection modify by line` | 12800 | 0.43 / 0.53 / 0.85 | 2.2 / 4.3 / 8.3 | x66.0 with elements, 35.2 ms (Chromium x1.4); x2.3 with quirks, 1.2 ms (Chromium x1.0) |
| `dom/textContent clears` | 1600 | 0.15 / 0.20 / 0.45 | 0.80 / 1.7 / 3.2 | x60.5 with observer, 12.1 ms (Chromium x1.6) |
| `cssom/removeProperty` | 100 | 1.1 / 2.2 / 4.3 | 0.06 / 0.11 / 0.22 | x6.5 with props, 14.2 ms (Chromium x1.0); x48.0 with longhands, 105.7 ms (Chromium x1.1) |
| `dom/append` | 3200 | 0.59 / 0.93 / 1.6 | 1.1 / 2.2 / 4.9 | x46.9 with observer, 43.8 ms (Chromium x1.6) |
| `geometry/offsetParent` | 100 | 0.97 / 1.8 / 3.6 | 0.05 / 0.10 / 0.20 | x44.8 with deep, 82.2 ms (Chromium x1.7) |
| `geometry/offsetTop` | 100 | 2.2 / 4.3 / 8.5 | 0.15 / 0.30 / 0.65 | x39.2 with deep, 166.7 ms (Chromium x1.9) |
| `dom/append fragment` | 6400 | 0.59 / 1.1 / 2.2 | 1.4 / 3.1 / 6.3 | x2.5 with deep, 2.8 ms (Chromium x1.4); x35.3 with observer, 39.5 ms (Chromium x1.0) |
| `cssom/computed enumerate` | 2 | 19.0 / 37.5 / 74.5 | 1.0 / 2.0 / 3.9 | x34.9 with vars, 1308.0 ms (Chromium x1.5) |
| `cssom/style.x write` | 100 | 0.80 / 1.6 / 3.1 | 0.02 / 0.04 / 0.08 | x6.2 with props, 10.0 ms (Chromium x0.9); x33.0 with longhands, 53.7 ms (Chromium x1.2) |
| `geometry/read layout after each remove` | 10 | 0.56 / 1.4 / 3.8 | 0.11 / 0.28 / 0.70 | x32.1 with elements, 45.0 ms (Chromium x1.0) |
| `cssom/setProperty custom` | 100 | 0.79 / 1.6 / 3.1 | 0.06 / 0.11 / 0.23 | x4.9 with props, 7.7 ms (Chromium x1.0); x31.7 with longhands, 50.0 ms (Chromium x1.0) |
| `geometry/read layout after each append` | 10 | 0.88 / 1.8 / 4.3 | 0.16 / 0.39 / 0.92 | x25.3 with elements, 45.6 ms (Chromium x1.2); x12.6 with deep, 22.6 ms (Chromium x4.7) |
| `geometry/read layout after display toggles` | 10 | 0.85 / 1.9 / 4.4 | 0.13 / 0.30 / 0.74 | x24.0 with elements, 44.8 ms (Chromium x1.0) |
| `forms/input.value write and layout` | 100 | 11.4 / 23.0 / 45.9 | 1.7 / 3.4 / 7.0 | x20.4 with elements, 468.4 ms (Chromium x1.1); x1.8 with rules, 41.3 ms (Chromium x1.1) |
| `dom/textContent += ` | 1600 | 0.87 / 1.7 / 3.4 | 2.4 / 7.6 / 24.4 | x19.8 with observer, 33.6 ms (Chromium x1.1) |
| `geometry/read layout after each text change` | 20 | 0.29 / 0.71 / 2.0 | 0.33 / 0.95 / 2.8 | x13.5 with elements, 9.6 ms (Chromium x1.0); x4.2 with quirks, 3.0 ms (Chromium x1.1); x17.7 with deep, 12.6 ms (Chromium x3.6) |
| `cssom/write then read layout` | 100 | 3.3 / 6.2 / 12.5 | 1.1 / 2.2 / 4.3 | x8.4 with elements, 52.0 ms (Chromium x1.0); x16.0 with deep, 99.3 ms (Chromium x8.2); x3.8 with props, 23.4 ms (Chromium x1.5); x13.5 with longhands, 83.9 ms (Chromium x1.3) |
| `dom/className write` | 1600 | 0.49 / 0.98 / 2.0 | 0.42 / 0.85 / 1.7 | x1.7 with rules, 1.7 ms (Chromium x1.0); x16.0 with observer, 15.7 ms (Chromium x1.9); x1.7 with attrs, 1.7 ms (Chromium x1.1) |
| `cssom/write then read computed` | 100 | 3.9 / 7.4 / 14.7 | 1.2 / 2.3 / 4.8 | x7.2 with elements, 53.0 ms (Chromium x1.1); x13.7 with deep, 101.3 ms (Chromium x7.8); x3.4 with props, 25.3 ms (Chromium x1.5); x11.2 with longhands, 82.9 ms (Chromium x1.4) |
| `geometry/checkVisibility` | 200 | 0.63 / 1.3 / 2.5 | 0.06 / 0.07 / 0.22 | x13.5 with deep, 17.0 ms (Chromium x2.4) |
| `relayout/change one in sticky` | 25 | 1.6 / 2.0 / 2.8 | 0.39 / 0.66 / 1.1 | x12.9 with elements, 26.3 ms (Chromium x1.0) |
| `relayout/change one in svg inline icons` | 25 | 1.7 / 2.0 / 2.6 | 0.47 / 0.85 / 2.4 | x12.2 with elements, 24.0 ms (Chromium x1.1); x2.8 with deep, 5.5 ms (Chromium x1.7) |
| `relayout/change one in inline text` | 25 | 1.7 / 2.0 / 2.7 | 0.41 / 0.58 / 1.0 | x11.8 with elements, 23.3 ms (Chromium x1.1) |
| `relayout/change one in inline-block` | 25 | 1.7 / 2.1 / 2.9 | 0.39 / 0.60 / 1.3 | x11.4 with elements, 23.9 ms (Chromium x1.4) |
| `relayout/change one in float` | 25 | 1.8 / 2.2 / 3.3 | 0.31 / 0.44 / 0.69 | x11.0 with elements, 24.5 ms (Chromium x1.0) |
| `relayout/change one in lists` | 25 | 1.9 / 2.2 / 3.1 | 0.28 / 0.35 / 0.56 | x11.0 with elements, 24.5 ms (Chromium x1.2) |
| `single/one class change with :lang(en).item` | 400 | 1.1 / 1.4 / 2.3 | 0.13 / 0.15 / 0.20 | x10.6 with quirks, 14.9 ms (Chromium x1.6) |
| `single/one class change with .item + .item` | 400 | 1.1 / 1.4 / 2.2 | 0.10 / 0.14 / 0.15 | x10.4 with quirks, 14.6 ms (Chromium x0.9) |
| `relayout/change one in flex row` | 25 | 2.0 / 2.5 / 3.2 | 0.97 / 2.1 / 0.87 | x10.4 with elements, 25.9 ms (Chromium x1.1); x1.8 with quirks, 4.5 ms (Chromium x1.1); x2.3 with deep, 5.8 ms (Chromium x1.5) |
| `single/one class change with .item ~ .item` | 400 | 1.1 / 1.4 / 2.3 | 0.14 / 0.15 / 0.23 | x10.3 with quirks, 14.7 ms (Chromium x1.2) |
| `single/one class change with .item:has(> .a + .t)` | 400 | 1.1 / 1.5 / 2.2 | 0.14 / 0.17 / 0.25 | x10.0 with quirks, 15.3 ms (Chromium x1.1) |
| `single/one class change with .item:has(.t)` | 400 | 1.2 / 1.5 / 2.4 | 0.15 / 0.18 / 0.20 | x9.8 with quirks, 15.1 ms (Chromium x1.3) |
| `relayout/change one in flex wrap` | 25 | 1.9 / 2.6 / 3.3 | 0.92 / 1.1 / 1.7 | x9.8 with elements, 24.9 ms (Chromium x1.3) |
| `relayout/change one in flex column` | 25 | 1.9 / 2.6 / 3.9 | 0.33 / 0.44 / 0.77 | x9.7 with elements, 25.1 ms (Chromium x1.1) |
| `relayout/change one in flex min/max clamps` | 25 | 2.0 / 2.7 / 3.8 | 0.32 / 0.45 / 2.8 | x9.5 with elements, 25.6 ms (Chromium x1.0) |
| `cssom/style shorthand write` | 100 | 3.5 / 6.9 / 13.4 | 0.05 / 0.09 / 0.20 | x4.5 with props, 30.9 ms (Chromium x1.3); x9.5 with longhands, 65.3 ms (Chromium x1.1) |
| `relayout/change one in relative and transform` | 25 | 2.0 / 2.7 / 3.8 | 0.26 / 0.43 / 0.62 | x9.3 with elements, 24.6 ms (Chromium x1.0) |
| `single/one class change with .item:nth-last-of-type(2n)` | 400 | 1.2 / 1.6 / 2.6 | 0.26 / 0.38 / 1.1 | x8.9 with quirks, 14.2 ms (Chromium x1.3) |
| `relayout/change one in columns` | 25 | 2.2 / 2.9 / 4.1 | 1.3 / 1.9 / 3.2 | x8.8 with elements, 25.2 ms (Chromium x1.2); x2.2 with deep, 6.2 ms (Chromium x1.4) |
| `relayout/change one in grid auto columns` | 25 | 2.1 / 2.8 / 4.0 | 1.1 / 2.4 / 4.7 | x8.8 with elements, 24.6 ms (Chromium x1.1) |
| `relayout/change one in grid auto rows` | 25 | 2.2 / 2.9 / 4.1 | 0.44 / 0.76 / 1.2 | x8.6 with elements, 25.0 ms (Chromium x0.9) |
| `single/one class change with .item:nth-last-child(2n)` | 400 | 1.1 / 1.7 / 2.9 | 0.23 / 0.50 / 0.80 | x8.6 with quirks, 14.3 ms (Chromium x1.0) |
| `relayout/change one in absolute` | 25 | 2.2 / 3.1 / 4.7 | 0.34 / 0.53 / 1.0 | x8.1 with elements, 25.1 ms (Chromium x1.0) |
| `events/dispatch bubbling` | 100 | 1.8 / 3.5 / 6.9 | 0.14 / 0.28 / 0.54 | x7.9 with deep, 27.5 ms (Chromium x2.5) |
| `editing/textarea insertText` | 100 | 3.5 / 3.6 / 3.9 | 1.1 / 1.7 / 2.8 | x7.4 with elements, 26.5 ms (Chromium x1.1) |
| `relayout/change one in float uneven` | 25 | 2.3 / 3.5 / 6.6 | 0.42 / 0.73 / 1.5 | x7.3 with elements, 25.7 ms (Chromium x1.2) |
| `dom/live list drained by className` | 100 | 0.85 / 2.2 / 6.7 | 0.13 / 0.42 / 1.4 | x7.0 with quirks, 15.3 ms (Chromium x1.0) |
| `dom/live getElementsByClassName loop` | 1600 | 0.28 / 0.43 / 0.85 | 0.14 / 0.25 / 0.50 | x6.9 with quirks, 3.0 ms (Chromium x1.8) |
| `relayout/change one in ruby` | 25 | 3.3 / 4.7 / 8.4 | 2.4 / 6.7 / 13.9 | x6.9 with elements, 32.5 ms (Chromium x0.9); x1.8 with deep, 8.4 ms (Chromium x1.1) |
| `relayout/change one in grid spans auto` | 25 | 2.9 / 4.4 / 8.1 | 2.2 / 4.8 / 9.5 | x6.3 with elements, 27.9 ms (Chromium x1.3) |
| `relayout/change one in table fixed` | 25 | 3.2 / 4.3 / 7.6 | 0.54 / 0.83 / 1.5 | x6.3 with elements, 27.0 ms (Chromium x1.1) |
| `forms/focus each` | 25 | 18.0 / 43.5 / 119 | 6.8 / 21.9 / 77.1 | x6.2 with elements, 271.0 ms (Chromium x1.1); x1.7 with quirks, 73.4 ms (Chromium x1.1) |
| `relayout/change one in block` | 25 | 0.58 / 0.66 / 0.79 | 0.24 / 0.33 / 0.47 | x4.8 with elements, 3.1 ms (Chromium x1.1); x3.8 with quirks, 2.5 ms (Chromium x1.0); x6.0 with deep, 4.0 ms (Chromium x3.2) |
| `dom/append many args` | 800 | 0.74 / 1.4 / 2.8 | 0.16 / 0.33 / 0.66 | x1.9 with quirks, 2.8 ms (Chromium x1.0); x5.8 with observer, 8.2 ms (Chromium x1.0) |
| `svg/svg text` | 100 | 0.28 / 0.47 / 0.87 | 0.08 / 0.11 / 0.19 | x5.7 with elements, 2.7 ms (Chromium x1.5) |
| `svg/attribute writes with layout` | 100 | 5.6 / 9.4 / 17.3 | 0.19 / 0.23 / 0.36 | x5.7 with elements, 53.3 ms (Chromium x1.2) |
| `single/one class change with .item:nth-child(2n of .item)` | 50 | 0.90 / 2.1 / 2.4 | 0.10 / 0.37 / 0.53 | x2.2 with elements, 4.6 ms (Chromium x0.9); x5.4 with quirks, 11.1 ms (Chromium x0.9) |
| `cssrules/container query flips` | 25 | 1.3 / 2.2 / 4.3 | 0.21 / 0.39 / 0.74 | x5.2 with elements, 11.7 ms (Chromium x1.1) |
| `dom/id changes` | 800 | 0.66 / 1.8 / 3.3 | 0.36 / 0.94 / 2.2 | x5.2 with observer, 9.6 ms (Chromium x1.3) |
| `layout/build ruby` | 50 | 0.71 / 1.4 / 3.1 | 0.90 / 2.0 / 4.1 | x5.0 with elements, 6.7 ms (Chromium x1.1) |
| `events/dispatch, listeners on other types` | 100 | 2.7 / 2.7 / 2.7 | 0.23 / 0.25 / 0.28 | x4.9 with deep, 13.2 ms (Chromium x2.5) |
| `relayout/change one in table` | 25 | 3.9 / 6.0 / 10.7 | 2.0 / 3.8 / 7.4 | x4.9 with elements, 29.2 ms (Chromium x1.0) |
| `relayout/change one in percent heights` | 25 | 0.68 / 0.87 / 1.2 | 0.26 / 0.35 / 0.49 | x3.8 with elements, 3.3 ms (Chromium x1.0); x3.6 with quirks, 3.2 ms (Chromium x1.1); x4.8 with deep, 4.1 ms (Chromium x3.2) |
| `relayout/change one in table collapsed borders` | 25 | 3.9 / 6.1 / 11.0 | 1.9 / 4.1 / 7.6 | x4.8 with elements, 29.0 ms (Chromium x1.1) |
| `ranges/change text node` | 200 | 0.65 / 1.1 / 2.2 | 1.0 / 2.2 / 4.3 | x4.7 with elements, 5.4 ms (Chromium x1.0) |
| `layout/build percent heights` | 50 | 0.38 / 0.61 / 1.1 | 0.33 / 0.70 / 1.3 | x4.7 with elements, 2.9 ms (Chromium x1.1) |
| `relayout/change one in table rowspan` | 25 | 4.0 / 6.2 / 11.0 | 2.5 / 6.1 / 11.5 | x4.6 with elements, 28.4 ms (Chromium x1.3) |
| `geometry/elementFromPoint` | 400 | 0.98 / 1.6 / 2.9 | 1.3 / 2.4 / 4.6 | x4.5 with elements, 7.3 ms (Chromium x1.4) |
| `relayout/change one in fit-content children` | 25 | 0.74 / 0.97 / 1.2 | 0.31 / 0.47 / 0.76 | x3.6 with elements, 3.4 ms (Chromium x1.1); x3.9 with quirks, 3.8 ms (Chromium x1.1); x4.4 with deep, 4.3 ms (Chromium x2.5) |
| `layout/build table fixed` | 25 | 0.40 / 0.66 / 1.2 | 0.44 / 0.97 / 1.9 | x4.4 with elements, 2.9 ms (Chromium x1.0) |
| `events/addEventListener on many` | 100 | 1.5 / 3.0 / 6.0 | 0.17 / 0.32 / 0.70 | x4.3 with deep, 13.2 ms (Chromium x2.1) |
| `relayout/change one in grid dense spans` | 25 | 3.3 / 7.1 / 31.4 | 0.80 / 1.4 / 2.4 | x4.3 with elements, 30.6 ms (Chromium x1.0) |
| `props/set textTransform` | 25 | 0.60 / 1.1 / 2.3 | 0.14 / 0.28 / 0.69 | x4.3 with elements, 4.7 ms (Chromium x1.0) |
| `layout/build fit-content children` | 50 | 0.40 / 0.66 / 1.3 | 0.43 / 0.88 / 1.8 | x4.3 with elements, 2.9 ms (Chromium x1.1) |
| `geometry/scrollTop writes` | 100 | 2.1 / 3.4 / 6.2 | 0.10 / 0.10 / 0.11 | x4.1 with elements, 14.0 ms (Chromium x1.1) |
| `relayout/change one in content-visibility` | 25 | 0.93 / 1.3 / 2.0 | 0.28 / 0.37 / 0.50 | x2.9 with elements, 3.7 ms (Chromium x1.1); x4.0 with quirks, 5.1 ms (Chromium x1.0) |
| `layout/build flex wrap` | 100 | 0.42 / 0.76 / 1.5 | 0.50 / 0.95 / 1.9 | x4.0 with elements, 3.0 ms (Chromium x1.0) |
| `dom/getAttribute` | 12800 | 0.31 / 0.60 / 1.2 | 0.57 / 1.1 / 2.3 | x3.8 with attrs, 2.3 ms (Chromium x1.7) |
| `layout/build grid dense spans` | 25 | 0.36 / 0.80 / 3.3 | 0.28 / 0.65 / 1.1 | x3.8 with elements, 3.0 ms (Chromium x1.0) |
| `dom/isConnected` | 1600 | 0.06 / 0.15 / 0.20 | 0.02 / 0.07 / 0.20 | x3.8 with deep, 0.6 ms (Chromium x0.8) |
| `layout/build table` | 25 | 0.47 / 0.87 / 1.5 | 0.45 / 0.85 / 2.1 | x3.5 with elements, 3.1 ms (Chromium x1.2) |
| `props/set float` | 25 | 0.60 / 1.1 / 2.1 | 0.14 / 0.32 / 0.64 | x3.5 with elements, 3.8 ms (Chromium x2.0) |
| `cssrules/generated content and counters` | 50 | 0.50 / 0.90 / 1.8 | 0.63 / 1.2 / 2.5 | x3.4 with elements, 3.1 ms (Chromium x1.1) |
| `layout/build float uneven` | 50 | 0.48 / 0.92 / 2.1 | 0.42 / 1.0 / 1.8 | x3.4 with elements, 3.2 ms (Chromium x1.0) |
| `layout/build columns` | 100 | 0.54 / 0.92 / 1.7 | 0.70 / 1.4 / 2.8 | x3.4 with elements, 3.2 ms (Chromium x1.1) |
| `dom/innerHTML write` | 400 | 1.0 / 1.9 / 3.9 | 0.34 / 0.68 / 1.2 | x3.4 with observer, 6.6 ms (Chromium x0.9) |
| `dom/innerHTML misnested formatting` | 200 | 0.52 / 1.0 / 1.9 | 0.52 / 0.92 / 2.0 | x3.3 with observer, 3.4 ms (Chromium x1.0) |
| `layout/build float` | 100 | 0.43 / 0.95 / 2.1 | 0.48 / 0.85 / 2.4 | x3.3 with elements, 3.2 ms (Chromium x1.1) |
| `props/set clear` | 25 | 0.59 / 1.0 / 2.1 | 0.12 / 0.24 / 0.47 | x3.3 with elements, 3.4 ms (Chromium x1.0) |
| `props/set wordSpacing` | 25 | 0.58 / 1.0 / 2.1 | 0.19 / 0.34 / 0.79 | x3.3 with elements, 3.4 ms (Chromium x1.1) |
| `relayout/change one in overflow scrollers` | 25 | 0.85 / 1.2 / 1.7 | 0.32 / 0.35 / 0.52 | x3.0 with elements, 3.5 ms (Chromium x1.1); x3.3 with quirks, 3.8 ms (Chromium x1.1) |
| `dom/childElementCount` | 200 | 0.38 / 1.4 / 4.6 | 0.27 / 1.3 / 4.8 | x3.3 with observer, 4.4 ms (Chromium x1.1) |
| `layout/build grid spans auto` | 50 | 0.59 / 1.0 / 2.0 | 0.58 / 1.1 / 2.5 | x3.3 with elements, 3.3 ms (Chromium x1.1) |
| `props/set boxSizing` | 25 | 0.60 / 1.1 / 2.2 | 0.12 / 0.26 / 0.49 | x3.2 with elements, 3.5 ms (Chromium x0.9) |
| `props/set letterSpacing` | 25 | 0.60 / 1.0 / 2.1 | 0.18 / 0.32 / 0.76 | x3.2 with elements, 3.3 ms (Chromium x1.0) |
| `props/set lineHeight` | 25 | 0.59 / 1.1 / 2.1 | 0.12 / 0.24 / 0.58 | x3.2 with elements, 3.4 ms (Chromium x1.2) |
| `props/set textAlign` | 25 | 0.61 / 1.1 / 2.1 | 0.12 / 0.26 / 0.48 | x3.2 with elements, 3.4 ms (Chromium x1.1) |
| `layout/build absolute` | 100 | 0.59 / 1.1 / 2.0 | 0.56 / 1.3 / 2.3 | x3.2 with elements, 3.3 ms (Chromium x1.0) |
| `props/set zIndex` | 25 | 0.66 / 1.2 / 2.3 | 0.05 / 0.11 / 0.19 | x3.1 with elements, 3.6 ms (Chromium x1.0) |
| `props/set fontStyle` | 25 | 0.66 / 1.1 / 2.3 | 0.14 / 0.29 / 0.56 | x3.1 with elements, 3.6 ms (Chromium x1.3) |
| `props/set height` | 25 | 0.64 / 1.1 / 2.1 | 0.12 / 0.27 / 0.52 | x3.1 with elements, 3.3 ms (Chromium x1.0) |
| `cssom/computed custom property` | 100 | 0.70 / 1.1 / 2.1 | 0.17 / 0.33 / 0.61 | x3.1 with elements, 3.4 ms (Chromium x0.9) |
| `props/set alignSelf` | 25 | 0.61 / 1.1 / 2.1 | 0.12 / 0.29 / 0.44 | x3.1 with elements, 3.5 ms (Chromium x1.0) |
| `props/set visibility` | 25 | 0.59 / 1.1 / 2.0 | 0.05 / 0.10 / 0.20 | x3.1 with elements, 3.3 ms (Chromium x1.0) |
| `single/one class change with .even ~ .odd .t` | 50 | 1.9 / 1.9 / 2.3 | 0.19 / 0.22 / 0.26 | x2.3 with elements, 4.5 ms (Chromium x1.2); x3.1 with quirks, 5.9 ms (Chromium x1.0) |
| `props/set direction` | 25 | 0.59 / 1.1 / 2.3 | 0.17 / 0.38 / 0.69 | x3.0 with elements, 3.4 ms (Chromium x1.2) |
| `props/set width` | 25 | 0.60 / 1.1 / 2.1 | 0.12 / 0.24 / 0.45 | x3.0 with elements, 3.4 ms (Chromium x1.1) |
| `props/set marginTop` | 25 | 0.63 / 1.1 / 2.2 | 0.12 / 0.30 / 0.57 | x3.0 with elements, 3.4 ms (Chromium x0.9) |
| `props/set wordBreak` | 25 | 0.62 / 1.1 / 2.3 | 0.12 / 0.24 / 0.68 | x3.0 with elements, 3.5 ms (Chromium x1.2) |
| `props/set maxHeight` | 25 | 0.63 / 1.1 / 2.2 | 0.12 / 0.28 / 0.54 | x3.0 with elements, 3.4 ms (Chromium x1.0) |
| `props/set borderTopWidth` | 25 | 0.61 / 1.1 / 2.3 | 0.12 / 0.30 / 0.57 | x3.0 with elements, 3.4 ms (Chromium x1.0) |
| `props/set top` | 25 | 0.64 / 1.2 / 2.1 | 0.05 / 0.09 / 0.19 | x3.0 with elements, 3.5 ms (Chromium x1.1) |
| `props/set tableLayout` | 25 | 0.63 / 1.2 / 2.2 | 0.12 / 0.28 / 0.49 | x3.0 with elements, 3.5 ms (Chromium x0.9) |
| `props/set listStyleType` | 25 | 0.60 / 1.1 / 2.1 | 0.13 / 0.26 / 0.52 | x3.0 with elements, 3.4 ms (Chromium x1.1) |
| `props/set objectFit` | 25 | 0.65 / 1.2 / 2.2 | 0.04 / 0.09 / 0.19 | x3.0 with elements, 3.5 ms (Chromium x1.2) |
| `props/set whiteSpaceCollapse` | 25 | 0.63 / 1.2 / 2.1 | 0.14 / 0.27 / 0.51 | x3.0 with elements, 3.5 ms (Chromium x1.1) |
| `props/set fontFamily` | 25 | 0.59 / 1.2 / 2.1 | 0.14 / 0.30 / 0.69 | x3.0 with elements, 3.5 ms (Chromium x0.9) |
| `forms/select innerHTML` | 100 | 0.63 / 1.2 / 2.2 | 0.81 / 1.6 / 3.4 | x3.0 with elements, 3.5 ms (Chromium x1.2) |
| `props/set aspectRatio` | 25 | 0.77 / 1.2 / 2.4 | 0.13 / 0.28 / 0.51 | x3.0 with elements, 3.6 ms (Chromium x1.1) |
| `props/set flexGrow` | 25 | 0.60 / 1.1 / 2.1 | 0.13 / 0.25 / 0.52 | x2.9 with elements, 3.4 ms (Chromium x0.9) |
| `props/set textIndent` | 25 | 0.59 / 1.1 / 2.2 | 0.14 / 0.28 / 0.63 | x2.9 with elements, 3.3 ms (Chromium x0.9) |
| `layout/build flex min/max clamps` | 100 | 0.73 / 1.2 / 2.2 | 0.80 / 1.6 / 3.0 | x2.9 with elements, 3.5 ms (Chromium x0.9) |
| `props/set display` | 25 | 0.70 / 1.2 / 2.2 | 0.22 / 0.43 / 1.0 | x2.9 with elements, 3.6 ms (Chromium x1.0) |
| `props/set counterIncrement` | 25 | 0.73 / 1.3 / 2.4 | 0.10 / 0.19 / 0.36 | x2.9 with elements, 3.7 ms (Chromium x1.3) |
| `props/set verticalAlign` | 25 | 0.61 / 1.2 / 2.1 | 0.13 / 0.22 / 0.48 | x2.9 with elements, 3.5 ms (Chromium x1.2) |
| `props/set paddingLeft` | 25 | 0.62 / 1.2 / 2.2 | 0.12 / 0.26 / 0.49 | x2.9 with elements, 3.5 ms (Chromium x1.0) |
| `props/set minWidth` | 25 | 0.63 / 1.2 / 2.2 | 0.11 / 0.24 / 0.45 | x2.9 with elements, 3.5 ms (Chromium x1.1) |
| `layout/build inline text` | 200 | 0.69 / 1.2 / 2.2 | 1.2 / 2.0 / 3.9 | x2.8 with elements, 3.4 ms (Chromium x1.0) |
| `props/set borderTopLeftRadius` | 25 | 0.63 / 1.2 / 2.2 | 0.06 / 0.09 / 0.20 | x2.8 with elements, 3.4 ms (Chromium x1.2) |
| `dom/getElementById after insert` | 200 | 1.3 / 2.6 / 4.9 | 0.18 / 0.36 / 0.86 | x2.8 with observer, 7.5 ms (Chromium x1.8) |
| `props/set columnCount` | 25 | 0.77 / 1.3 / 2.4 | 0.25 / 0.51 / 1.1 | x2.8 with elements, 3.5 ms (Chromium x1.0) |
| `props/set order` | 25 | 0.66 / 1.3 / 2.2 | 0.11 / 0.26 / 0.45 | x2.7 with elements, 3.5 ms (Chromium x1.1) |
| `dom/innerText write` | 100 | 0.32 / 0.65 / 1.2 | 0.05 / 0.09 / 0.21 | x2.7 with observer, 1.8 ms (Chromium x1.2) |
| `select/qsa .item:nth-child(2n of .item)` | 200 | 0.50 / 1.7 / 6.1 | 0.06 / 0.09 / 0.16 | x2.6 with quirks, 4.4 ms (Chromium x1.3) |
| `layout/build block` | 200 | 0.65 / 1.3 / 2.3 | 0.97 / 1.9 / 3.8 | x2.6 with elements, 3.4 ms (Chromium x1.0) |
| `props/set writingMode` | 25 | 0.76 / 1.4 / 2.7 | 0.17 / 0.32 / 0.88 | x2.6 with elements, 3.6 ms (Chromium x1.1) |
| `layout/build flex row` | 200 | 0.81 / 1.4 / 2.6 | 1.1 / 2.1 / 4.7 | x2.6 with elements, 3.7 ms (Chromium x1.0) |
| `layout/build lists` | 200 | 0.79 / 1.4 / 2.6 | 2.8 / 5.9 / 11.2 | x2.6 with elements, 3.6 ms (Chromium x1.0) |
| `props/set gridColumnStart` | 25 | 0.64 / 1.4 / 2.3 | 0.13 / 0.26 / 0.49 | x2.6 with elements, 3.5 ms (Chromium x1.2) |
| `svg/use elements` | 100 | 0.90 / 1.5 / 3.0 | 0.90 / 1.9 / 3.4 | x2.6 with elements, 4.0 ms (Chromium x1.1) |
| `single/one class change with *` | 50 | 1.9 / 2.0 / 2.5 | 0.16 / 0.20 / 0.28 | x2.6 with elements, 5.2 ms (Chromium x1.1) |
| `cssrules/variable chain` | 320 | 0.52 / 1.6 / 5.4 | 0.25 / 0.64 / 2.4 | x2.5 with elements, 4.0 ms (Chromium x1.1) |
| `dom/normalize` | 100 | 0.17 / 0.29 / 0.59 | 0.15 / 0.38 / 1.1 | x2.5 with observer, 0.7 ms (Chromium x1.1) |
| `forms/textarea.value long` | 6400 | 0.93 / 1.6 / 3.0 | 29.1 / 62.3 / 177 | x2.5 with elements, 3.9 ms (Chromium x1.0) |
| `dom/dataset write` | 200 | 0.88 / 1.7 / 3.3 | 0.07 / 0.16 / 0.35 | x2.5 with attrs, 4.3 ms (Chromium x1.1) |
| `single/one class change with :where(.odd,.x) :is(.t)` | 50 | 1.9 / 2.0 / 2.5 | 0.18 / 0.23 / 0.29 | x2.5 with elements, 5.0 ms (Chromium x1.0) |
| `layout/build flex column` | 200 | 0.88 / 1.6 / 3.0 | 0.83 / 1.6 / 3.9 | x2.4 with elements, 3.9 ms (Chromium x1.2) |
| `layout/build table collapsed borders` | 50 | 0.88 / 1.6 / 3.1 | 1.1 / 2.0 / 4.1 | x2.4 with elements, 3.9 ms (Chromium x1.1) |
| `single/one class change with .item:nth-of-type(2n)` | 50 | 0.85 / 2.0 / 2.4 | 0.11 / 0.27 / 0.36 | x2.4 with elements, 4.9 ms (Chromium x1.0) |
| `cssrules/root variable change` | 200 | 0.87 / 1.6 / 2.8 | 1.2 / 2.6 / 5.0 | x2.4 with elements, 3.8 ms (Chromium x1.0) |
| `single/one class change with div div b` | 50 | 1.9 / 2.0 / 2.4 | 0.18 / 0.23 / 0.28 | x2.3 with elements, 4.7 ms (Chromium x0.9) |
| `layout/build grid auto rows` | 200 | 0.92 / 1.7 / 3.6 | 1.3 / 2.6 / 5.0 | x2.3 with elements, 4.1 ms (Chromium x0.9) |
| `single/one class change with div` | 50 | 2.0 / 2.0 / 2.5 | 0.20 / 0.22 / 0.28 | x2.3 with elements, 4.8 ms (Chromium x1.1) |
| `cssom/getComputedStyle each` | 1600 | 0.22 / 0.37 / 0.90 | 0.58 / 1.2 / 2.8 | x2.3 with deep, 0.9 ms (Chromium x1.0) |
| `single/one class change with :first-child` | 50 | 1.9 / 2.0 / 2.4 | 0.19 / 0.22 / 0.31 | x2.3 with elements, 4.6 ms (Chromium x1.1) |
| `single/one class change with :last-child` | 50 | 2.0 / 2.1 / 2.6 | 0.18 / 0.21 / 0.30 | x2.3 with elements, 4.7 ms (Chromium x1.1) |
| `single/one class change with .list .t` | 50 | 1.9 / 2.1 / 2.4 | 0.18 / 0.20 / 0.30 | x2.3 with elements, 4.7 ms (Chromium x1.1) |
| `single/one class change with [title~="y"]` | 50 | 2.0 / 2.0 / 2.5 | 0.19 / 0.20 / 0.28 | x2.3 with elements, 4.5 ms (Chromium x1.1) |
| `single/one class change with :not(.item)` | 50 | 2.0 / 2.1 / 2.5 | 0.16 / 0.19 / 0.26 | x2.3 with elements, 4.8 ms (Chromium x1.1) |
| `single/one class change with b:only-of-type` | 50 | 2.0 / 2.1 / 2.5 | 0.19 / 0.21 / 0.31 | x2.3 with elements, 4.6 ms (Chromium x1.1) |
| `single/one class change with [data-i="0"]` | 50 | 1.9 / 1.9 / 2.3 | 0.19 / 0.21 / 0.29 | x2.2 with elements, 4.4 ms (Chromium x1.1) |
| `layout/build grid auto columns` | 200 | 0.93 / 1.8 / 3.8 | 1.1 / 2.1 / 5.1 | x2.2 with elements, 4.0 ms (Chromium x1.2) |
| `single/one class change with .list > .item > .t` | 50 | 2.0 / 2.1 / 2.3 | 0.18 / 0.21 / 0.31 | x2.2 with elements, 4.6 ms (Chromium x1.0) |
| `single/one class change with .a + .t` | 50 | 1.9 / 2.0 / 2.3 | 0.17 / 0.24 / 0.28 | x2.2 with elements, 4.5 ms (Chromium x0.9) |
| `single/one class change with .item.odd` | 50 | 0.83 / 2.0 / 2.6 | 0.09 / 0.22 / 0.27 | x2.2 with elements, 4.4 ms (Chromium x1.0) |
| `layout/build table rowspan` | 50 | 0.93 / 1.8 / 3.3 | 1.3 / 2.2 / 5.8 | x2.2 with elements, 4.0 ms (Chromium x1.2) |
| `geometry/resize container` | 25 | 0.69 / 1.3 / 2.2 | 0.63 / 1.4 / 2.9 | x2.0 with elements, 2.6 ms (Chromium x1.1); x2.2 with deep, 2.8 ms (Chromium x1.2) |
| `single/one class change with [title*="y z"]` | 50 | 1.9 / 2.0 / 2.5 | 0.17 / 0.20 / 0.30 | x2.2 with elements, 4.5 ms (Chromium x1.1) |
| `layout/build margin collapse` | 100 | 0.98 / 1.8 / 3.4 | 0.45 / 0.85 / 1.6 | x2.2 with elements, 4.0 ms (Chromium x1.0) |
| `svg/path d writes` | 3200 | 1.0 / 1.9 / 3.7 | 0.02 / 0.02 / 0.04 | x2.2 with elements, 4.2 ms (Chromium x1.1) |
| `single/one class change with :is(.a,.t)` | 50 | 1.9 / 2.1 / 2.7 | 0.15 / 0.21 / 0.25 | x2.2 with elements, 4.5 ms (Chromium x1.0) |
| `single/one class change with .item:nth-child(2n)` | 50 | 0.79 / 2.0 / 2.4 | 0.10 / 0.27 / 0.44 | x2.2 with elements, 4.4 ms (Chromium x1.1) |
| `ranges/caretRangeFromPoint` | 12800 | 1.1 / 2.1 / 3.8 | 3.2 / 6.3 / 15.1 | x2.2 with elements, 4.4 ms (Chromium x1.3) |
| `single/one class change with [data-i]` | 50 | 1.9 / 2.0 / 2.4 | 0.20 / 0.23 / 0.31 | x2.1 with elements, 4.3 ms (Chromium x1.0) |
| `geometry/scrollIntoView` | 25 | 4.5 / 9.7 / 20.2 | 0.14 / 0.27 / 0.53 | x2.1 with elements, 20.2 ms (Chromium x1.0) |
| `props/set fontWeight` | 25 | 0.90 / 1.7 / 2.4 | 0.14 / 0.30 / 0.59 | x2.1 with elements, 3.5 ms (Chromium x1.0) |
| `single/one class change with [title$="Z" i]` | 50 | 1.9 / 2.1 / 2.3 | 0.18 / 0.21 / 0.29 | x2.1 with elements, 4.3 ms (Chromium x0.9) |
| `single/one class change with .item` | 50 | 2.0 / 2.2 / 2.5 | 0.21 / 0.23 / 0.31 | x2.0 with elements, 4.4 ms (Chromium x1.0) |
| `ranges/textContent of a long paragraph` | 1600 | 0.58 / 1.1 / 2.2 | 0.93 / 1.9 / 3.7 | x2.0 with quirks, 2.2 ms (Chromium x1.1) |
| `restyle/restyle .item:nth-child(2n of .item)` | 50 | 0.39 / 0.85 / 2.0 | 0.17 / 0.31 / 0.52 | x1.9 with quirks, 1.6 ms (Chromium x1.0) |
| `forms/FormData` | 100 | 0.64 / 1.1 / 2.1 | 0.06 / 0.12 / 0.20 | x1.9 with quirks, 2.1 ms (Chromium x0.8) |
| `dom/DOMParser XML` | 100 | 1.0 / 1.8 / 3.7 | 0.11 / 0.20 / 0.38 | x1.8 with quirks, 3.3 ms (Chromium x1.0) |
| `ranges/range toString` | 100 | 0.35 / 1.1 / 3.9 | 0.02 / 0.02 / 0.03 | x1.7 with quirks, 1.8 ms (Chromium x0.6) |

## At least x5 Chromium's time (378)

| Case | n | Goose ms at n / 2n / 4n | Chromium ms | Why |
| --- | ---: | ---: | ---: | --- |
| `geometry/unrelated write keeps layout` | 1600 | 0.60 / 0.63 / 0.60 | 0.08 / 0.05 / 0.00 | x4301.0 Chromium at n=3200 quirks |
| `cssom/deleteRule` | 100 | 10.0 / 35.9 / 135 | 0.02 / 0.03 / 0.09 | x1570.6 Chromium at n=400 |
| `cssom/style.x write` | 100 | 0.80 / 1.6 / 3.1 | 0.02 / 0.04 / 0.08 | x1137.2 Chromium at n=200 longhands |
| `cssom/cssRules[i].style write` | 100 | 19.2 / 70.6 / 275 | 0.07 / 0.15 / 0.27 | x1005.5 Chromium at n=400 |
| `cssom/removeProperty` | 100 | 1.1 / 2.2 / 4.3 | 0.06 / 0.11 / 0.22 | x909.0 Chromium at n=200 longhands |
| `cssom/style shorthand write` | 100 | 3.5 / 6.9 / 13.4 | 0.05 / 0.09 / 0.20 | x665.8 Chromium at n=200 longhands |
| `regex/class run then miss` | 50 | 0.26 / 1.0 / 13.0 | 0.00 / 0.00 / 0.00 | x650.0 Chromium at n=200 |
| `forms/form.elements by name` | 100 | 15.2 / 58.7 / 232 | 0.09 / 0.20 / 0.39 | x602.0 Chromium at n=400 |
| `geometry/offsetParent` | 100 | 0.97 / 1.8 / 3.6 | 0.05 / 0.10 / 0.20 | x484.8 Chromium at n=200 deep |
| `cssom/computed enumerate` | 2 | 19.0 / 37.5 / 74.5 | 1.0 / 2.0 / 3.9 | x451.0 Chromium at n=4 vars |
| `cssom/setProperty custom` | 100 | 0.79 / 1.6 / 3.1 | 0.06 / 0.11 / 0.23 | x450.0 Chromium at n=200 longhands |
| `forms/disabled toggle` | 100 | 16.9 / 60.7 / 234 | 0.18 / 0.35 / 0.57 | x409.0 Chromium at n=400 |
| `cssom/insertRule at 0` | 100 | 11.3 / 39.2 / 152 | 0.08 / 0.17 / 0.37 | x408.4 Chromium at n=400 |
| `cssom/many custom properties on one` | 50 | 1.6 / 14.3 / 63.7 | 0.04 / 0.07 / 0.16 | x394.9 Chromium at n=200 |
| `cssom/insertRule` | 100 | 10.8 / 37.8 / 143 | 0.09 / 0.18 / 0.36 | x393.6 Chromium at n=400 |
| `streams/Headers` | 25 | 0.93 / 4.8 / 32.2 | 0.02 / 0.04 / 0.10 | x328.4 Chromium at n=100 |
| `objects/parse big script` | 400 | 0.17 / 0.73 / 7.7 | 0.01 / 0.01 / 0.02 | x318.3 Chromium at n=1600 |
| `cssom/parse stylesheet` | 100 | 3.1 / 6.2 / 14.2 | 0.01 / 0.03 / 0.05 | x297.9 Chromium at n=400 |
| `geometry/offsetTop` | 100 | 2.2 / 4.3 / 8.5 | 0.15 / 0.30 / 0.65 | x294.2 Chromium at n=200 deep |
| `cssom/parse one rule many declarations` | 100 | 2.6 / 5.2 / 4.4 | 0.00 / 0.01 / 0.01 | x275.0 Chromium at n=200 quirks |
| `regex/lazy dot` | 200 | 0.29 / 1.1 / 4.5 | 0.00 / 0.01 / 0.01 | x222.5 Chromium at n=800 |
| `svg/attribute writes with layout` | 100 | 5.6 / 9.4 / 17.3 | 0.19 / 0.23 / 0.36 | x198.6 Chromium at n=200 elements |
| `forms/form reset` | 100 | 17.5 / 63.0 / 233 | 0.32 / 0.76 / 1.4 | x172.7 Chromium at n=400 |
| `svg/getBBox of group` | 800 | 0.88 / 1.7 / 3.4 | 0.01 / 0.01 / 0.00 | x167.5 Chromium at n=3200 |
| `svg/path d writes` | 3200 | 1.0 / 1.9 / 3.7 | 0.02 / 0.02 / 0.04 | x167.2 Chromium at n=6400 elements |
| `geometry/read layout after each remove` | 10 | 0.56 / 1.4 / 3.8 | 0.11 / 0.28 / 0.70 | x161.3 Chromium at n=20 elements |
| `geometry/read layout after display toggles` | 10 | 0.85 / 1.9 / 4.4 | 0.13 / 0.30 / 0.74 | x149.3 Chromium at n=20 elements |
| `arrays/splice middle` | 100 | 0.35 / 1.2 / 4.3 | 0.01 / 0.01 / 0.03 | x134.2 Chromium at n=400 |
| `canvas/drawImage self` | 25 | 82.8 / 165 / 335 | 0.92 / 1.4 / 2.5 | x133.9 Chromium at n=100 |
| `geometry/scrollTop writes` | 100 | 2.1 / 3.4 / 6.2 | 0.10 / 0.10 / 0.11 | x132.6 Chromium at n=200 elements |
| `single/one class change with .item:has(+ .item)` | 50 | 6.5 / 9.1 / 13.9 | 0.10 / 0.09 / 0.12 | x124.9 Chromium at n=100 elements |
| `ranges/range toString` | 100 | 0.35 / 1.1 / 3.9 | 0.02 / 0.02 / 0.03 | x123.2 Chromium at n=400 |
| `forms/input.value write and layout` | 100 | 11.4 / 23.0 / 45.9 | 1.7 / 3.4 / 7.0 | x120.1 Chromium at n=200 elements |
| `single/one class change with .item + .item` | 400 | 1.1 / 1.4 / 2.2 | 0.10 / 0.14 / 0.15 | x116.8 Chromium at n=800 quirks |
| `typed/DataView` | 400 | 0.56 / 1.2 / 2.2 | 0.00 / 0.00 / 0.00 | x111.7 Chromium at n=1600 |
| `cssrules/nested rules` | 50 | 0.48 / 0.92 / 2.1 | 0.01 / 0.01 / 0.02 | x105.0 Chromium at n=200 |
| `objects/deep prototype chain read` | 20 | 0.01 / 0.01 / 2.1 | 0.01 / 0.01 / 0.01 | x103.3 Chromium at n=80 |
| `geometry/checkVisibility` | 200 | 0.63 / 1.3 / 2.5 | 0.06 / 0.07 / 0.22 | x100.5 Chromium at n=400 deep |
| `geometry/read layout after each append` | 10 | 0.88 / 1.8 / 4.3 | 0.16 / 0.39 / 0.92 | x96.5 Chromium at n=20 elements |
| `typed/subarray each` | 100 | 0.46 / 0.90 / 1.9 | 0.00 / 0.01 / 0.01 | x93.3 Chromium at n=400 |
| `objects/add and delete same key` | 12800 | 0.41 / 0.81 / 1.7 | 0.60 / 1.1 / 2.2 | x93.0 Chromium at n=25600 bigobject |
| `objects/parse big array literal` | 800 | 0.24 / 0.59 / 6.2 | 0.01 / 0.02 / 0.07 | x88.0 Chromium at n=3200 |
| `single/one class change with .item ~ .item` | 400 | 1.1 / 1.4 / 2.3 | 0.14 / 0.15 / 0.23 | x84.0 Chromium at n=800 quirks |
| `objects/spread object` | 200 | 0.58 / 1.3 / 2.4 | 0.01 / 0.02 / 0.03 | x80.6 Chromium at n=800 |
| `single/one class change with .item:has(> .a + .t)` | 400 | 1.1 / 1.5 / 2.2 | 0.14 / 0.17 / 0.25 | x76.5 Chromium at n=800 quirks |
| `geometry/scrollIntoView` | 25 | 4.5 / 9.7 / 20.2 | 0.14 / 0.27 / 0.53 | x72.7 Chromium at n=50 elements |
| `strings/codePointAt, astral` | 800 | 0.67 / 1.4 / 2.7 | 0.01 / 0.02 / 0.04 | x71.8 Chromium at n=3200 |
| `single/one class change with .item:has(.t)` | 400 | 1.2 / 1.5 / 2.4 | 0.15 / 0.18 / 0.20 | x67.1 Chromium at n=800 quirks |
| `ranges/selection modify by word` | 12800 | 0.69 / 0.70 / 0.75 | 2.9 / 5.0 / 9.8 | x64.8 Chromium at n=25600 elements |
| `single/one class change with :lang(en).item` | 400 | 1.1 / 1.4 / 2.3 | 0.13 / 0.15 / 0.20 | x63.9 Chromium at n=800 quirks |
| `relayout/change one in lists` | 25 | 1.9 / 2.2 / 3.1 | 0.28 / 0.35 / 0.56 | x58.8 Chromium at n=50 elements |
| `forms/checkbox click()` | 100 | 11.8 / 23.2 / 46.6 | 0.22 / 0.47 / 0.80 | x58.3 Chromium at n=400 |
| `relayout/change one in relative and transform` | 25 | 2.0 / 2.7 / 3.8 | 0.26 / 0.43 / 0.62 | x58.1 Chromium at n=50 elements |
| `select/qsa :first-child` | 400 | 0.30 / 1.3 / 5.8 | 0.02 / 0.06 / 0.10 | x58.0 Chromium at n=1600 |
| `relayout/change one in float` | 25 | 1.8 / 2.2 / 3.3 | 0.31 / 0.44 / 0.69 | x57.6 Chromium at n=50 elements |
| `single/one class change with .item:has(~ .item)` | 50 | 6.7 / 9.2 / 14.2 | 0.15 / 0.24 / 0.32 | x56.4 Chromium at n=100 elements |
| `strings/BigInt toString` | 1600 | 0.39 / 1.5 / 6.0 | 0.01 / 0.04 / 0.11 | x56.4 Chromium at n=6400 |
| `relayout/change one in flex min/max clamps` | 25 | 2.0 / 2.7 / 3.8 | 0.32 / 0.45 / 2.8 | x55.2 Chromium at n=50 elements |
| `arrays/for of entries` | 1600 | 0.54 / 1.1 / 2.4 | 0.01 / 0.02 / 0.05 | x55.0 Chromium at n=3200 |
| `forms/radio group toggle` | 100 | 18.8 / 73.6 / 291 | 0.40 / 1.5 / 6.3 | x53.3 Chromium at n=200 elements |
| `geometry/scrollHeight of the list` | 1600 | 0.28 / 0.50 / 1.0 | 0.04 / 0.07 / 0.00 | x52.5 Chromium at n=6400 |
| `relayout/change one in flex column` | 25 | 1.9 / 2.6 / 3.9 | 0.33 / 0.44 / 0.77 | x52.1 Chromium at n=50 elements |
| `workers/transfer buffer` | 1000 | 2.1 / 3.7 / 5.8 | 0.13 / 0.09 / 0.11 | x50.7 Chromium at n=4000 |
| `select/qsa :last-child` | 200 | 0.17 / 0.53 / 3.0 | 0.02 / 0.03 / 0.06 | x50.0 Chromium at n=800 |
| `dom/classList toggle` | 100 | 1.6 / 3.2 / 6.2 | 0.04 / 0.08 / 0.16 | x47.6 Chromium at n=200 quirks |
| `canvas/gradient many stops` | 100 | 6.2 / 11.5 / 25.6 | 0.48 / 0.50 / 0.54 | x47.4 Chromium at n=400 |
| `relayout/change one in absolute` | 25 | 2.2 / 3.1 / 4.7 | 0.34 / 0.53 / 1.0 | x47.4 Chromium at n=50 elements |
| `arrays/sparse huge index` | 100 | 0.79 / 1.6 / 3.3 | 0.02 / 0.04 / 0.07 | x45.9 Chromium at n=400 |
| `strings/for of` | 800 | 0.81 / 1.5 / 3.2 | 0.02 / 0.04 / 0.07 | x44.5 Chromium at n=3200 |
| `strings/localeCompare sort` | 100 | 0.38 / 0.87 / 2.0 | 0.01 / 0.02 / 0.05 | x40.0 Chromium at n=400 |
| `svg/svg char positions` | 100 | 7.0 / 26.4 / 103 | 0.25 / 0.66 / 3.0 | x39.8 Chromium at n=200 |
| `strings/prepend` | 3200 | 0.61 / 1.2 / 2.5 | 0.02 / 0.03 / 0.06 | x39.5 Chromium at n=12800 |
| `events/dispatch bubbling` | 100 | 1.8 / 3.5 / 6.9 | 0.14 / 0.28 / 0.54 | x39.3 Chromium at n=200 deep |
| `select/qsa .item:nth-child(2n of .item)` | 200 | 0.50 / 1.7 / 6.1 | 0.06 / 0.09 / 0.16 | x39.1 Chromium at n=400 quirks |
| `relayout/change one in sticky` | 25 | 1.6 / 2.0 / 2.8 | 0.39 / 0.66 / 1.1 | x39.0 Chromium at n=50 elements |
| `relayout/change one in inline text` | 25 | 1.7 / 2.0 / 2.7 | 0.41 / 0.58 / 1.0 | x38.1 Chromium at n=50 elements |
| `dom/live list drained by className` | 100 | 0.85 / 2.2 / 6.7 | 0.13 / 0.42 / 1.4 | x37.5 Chromium at n=200 quirks |
| `collections/Map iterate` | 1600 | 0.54 / 1.0 / 2.1 | 0.01 / 0.03 / 0.07 | x37.5 Chromium at n=3200 |
| `strings/concat +=` | 3200 | 0.58 / 1.2 / 2.4 | 0.02 / 0.03 / 0.07 | x36.8 Chromium at n=6400 |
| `strings/indexOf miss` | 12800 | 0.64 / 1.3 / 2.5 | 0.02 / 0.04 / 0.07 | x36.5 Chromium at n=51200 |
| `collections/Set union` | 12800 | 1.1 / 1.6 / 3.8 | 0.03 / 0.05 / 0.15 | x36.1 Chromium at n=25600 |
| `props/set top` | 25 | 0.64 / 1.2 / 2.1 | 0.05 / 0.09 / 0.19 | x35.7 Chromium at n=50 elements |
| `arrays/shift queue` | 800 | 0.46 / 1.4 / 4.4 | 0.03 / 0.06 / 0.12 | x35.7 Chromium at n=3200 |
| `dom/getElementById` | 400 | 1.7 / 2.4 / 3.6 | 0.05 / 0.14 / 0.32 | x35.4 Chromium at n=400 |
| `props/set zIndex` | 25 | 0.66 / 1.2 / 2.3 | 0.05 / 0.11 / 0.19 | x35.1 Chromium at n=50 elements |
| `relayout/change one in grid auto rows` | 25 | 2.2 / 2.9 / 4.1 | 0.44 / 0.76 / 1.2 | x35.0 Chromium at n=50 elements |
| `dom/many attributes on one` | 50 | 0.48 / 0.97 / 1.9 | 0.01 / 0.03 / 0.09 | x34.5 Chromium at n=100 quirks |
| `forms/checkbox toggle` | 100 | 0.56 / 1.1 / 2.2 | 0.02 / 0.05 / 0.08 | x33.6 Chromium at n=200 quirks |
| `dom/innerHTML many attributes` | 200 | 0.61 / 1.4 / 3.6 | 0.03 / 0.06 / 0.13 | x33.2 Chromium at n=400 quirks |
| `ranges/range cloneContents` | 100 | 0.69 / 1.9 / 6.4 | 0.05 / 0.09 / 0.19 | x33.1 Chromium at n=400 |
| `forms/labels` | 100 | 15.4 / 63.1 / 264 | 0.55 / 2.1 / 8.0 | x33.0 Chromium at n=400 |
| `single/one class change with .item:nth-child(2n of .item)` | 50 | 0.90 / 2.1 / 2.4 | 0.10 / 0.37 / 0.53 | x32.6 Chromium at n=100 quirks |
| `props/set borderTopLeftRadius` | 25 | 0.63 / 1.2 / 2.2 | 0.06 / 0.09 / 0.20 | x32.6 Chromium at n=50 elements |
| `dom/closest` | 400 | 0.83 / 1.6 / 3.3 | 0.03 / 0.06 / 0.10 | x32.5 Chromium at n=1600 |
| `cssom/cssText write` | 100 | 3.2 / 6.2 / 12.4 | 0.10 / 0.21 / 0.43 | x32.4 Chromium at n=200 quirks |
| `objects/generators` | 800 | 0.38 / 0.77 / 1.5 | 0.01 / 0.03 / 0.05 | x32.2 Chromium at n=3200 |
| `arrays/push and shift queue` | 400 | 0.24 / 0.71 / 2.2 | 0.02 / 0.04 / 0.07 | x31.7 Chromium at n=1600 |
| `cssom/replaceSync` | 100 | 0.45 / 1.3 / 4.0 | 0.03 / 0.07 / 0.13 | x31.0 Chromium at n=400 |
| `props/set visibility` | 25 | 0.59 / 1.1 / 2.0 | 0.05 / 0.10 / 0.20 | x30.6 Chromium at n=50 elements |
| `props/set objectFit` | 25 | 0.65 / 1.2 / 2.2 | 0.04 / 0.09 / 0.19 | x30.4 Chromium at n=50 elements |
| `dom/matches` | 400 | 0.87 / 1.7 / 3.5 | 0.03 / 0.09 / 0.18 | x30.3 Chromium at n=400 |
| `relayout/change one in table fixed` | 25 | 3.2 / 4.3 / 7.6 | 0.54 / 0.83 / 1.5 | x30.0 Chromium at n=50 elements |
| `dom/assignedNodes` | 100 | 0.16 / 0.30 / 0.60 | 0.01 / 0.01 / 0.01 | x30.0 Chromium at n=400 |
| `cssrules/rules matching one element` | 3200 | 0.60 / 1.2 / 2.1 | 0.01 / 0.37 / 0.77 | x30.0 Chromium at n=3200 |
| `relayout/change one in float uneven` | 25 | 2.3 / 3.5 / 6.6 | 0.42 / 0.73 / 1.5 | x29.5 Chromium at n=50 elements |
| `dom/XPath` | 100 | 1.3 / 2.4 / 4.8 | 0.06 / 0.10 / 0.20 | x29.4 Chromium at n=200 quirks |
| `relayout/change one in inline-block` | 25 | 1.7 / 2.1 / 2.9 | 0.39 / 0.60 / 1.3 | x29.4 Chromium at n=50 elements |
| `select/qsa .even ~ .odd .t` | 800 | 0.50 / 1.0 / 1.8 | 0.02 / 0.07 / 0.20 | x29.0 Chromium at n=1600 deep |
| `cssom/write then read layout` | 100 | 3.3 / 6.2 / 12.5 | 1.1 / 2.2 / 4.3 | x28.9 Chromium at n=200 longhands |
| `single/one class change with .item:nth-last-child(2n)` | 400 | 1.1 / 1.7 / 2.9 | 0.23 / 0.50 / 0.80 | x28.6 Chromium at n=800 quirks |
| `workers/burst` | 10 | 2.0 / 3.1 / 8.2 | 0.16 / 0.21 / 0.29 | x28.5 Chromium at n=40 |
| `events/dispatch in a deep tree` | 10 | 4.0 / 5.0 / 7.1 | 0.15 / 0.18 / 0.27 | x28.4 Chromium at n=20 |
| `single/one class change with .item:nth-last-of-type(2n)` | 400 | 1.2 / 1.6 / 2.6 | 0.26 / 0.38 / 1.1 | x28.4 Chromium at n=800 quirks |
| `events/el.click()` | 100 | 6.9 / 12.7 / 25.8 | 0.26 / 0.45 / 1.3 | x28.2 Chromium at n=200 deep |
| `cssrules/container query flips` | 25 | 1.3 / 2.2 / 4.3 | 0.21 / 0.39 / 0.74 | x28.1 Chromium at n=50 elements |
| `select/qsa :only-child` | 400 | 0.29 / 1.3 / 5.6 | 0.03 / 0.06 / 0.20 | x28.0 Chromium at n=1600 |
| `arrays/spread copies` | 3200 | 0.84 / 1.7 / 3.4 | 0.03 / 0.06 / 0.15 | x27.5 Chromium at n=6400 |
| `workers/clone big object` | 100 | 5.1 / 7.0 / 11.2 | 0.19 / 0.27 / 0.47 | x27.5 Chromium at n=100 |
| `canvas/fillText long` | 100 | 4.0 / 7.9 / 15.0 | 0.39 / 0.44 / 0.55 | x27.3 Chromium at n=400 |
| `single/one class change with .even ~ .odd .t` | 50 | 1.9 / 1.9 / 2.3 | 0.19 / 0.22 / 0.26 | x27.2 Chromium at n=100 quirks |
| `select/qsa :scope > .list` | 800 | 0.40 / 0.90 / 1.5 | 0.02 / 0.03 / 1.0 | x27.0 Chromium at n=1600 |
| `relayout/change one in svg inline icons` | 25 | 1.7 / 2.0 / 2.6 | 0.47 / 0.85 / 2.4 | x26.7 Chromium at n=50 elements |
| `streams/randomUUID` | 100 | 4.5 / 8.8 / 17.6 | 0.17 / 0.45 / 0.70 | x26.0 Chromium at n=100 |
| `dom/dataset keys` | 50 | 0.55 / 1.7 / 5.9 | 0.03 / 0.08 / 0.24 | x25.5 Chromium at n=100 elements |
| `arrays/splice delete all` | 12800 | 0.20 / 0.42 / 0.85 | 0.01 / 0.02 / 0.03 | x25.5 Chromium at n=51200 |
| `select/qsa .item` | 800 | 0.50 / 0.85 / 1.7 | 0.06 / 0.03 / 0.15 | x25.5 Chromium at n=1600 |
| `dom/dataset write` | 200 | 0.88 / 1.7 / 3.3 | 0.07 / 0.16 / 0.35 | x25.0 Chromium at n=400 attrs |
| `cssom/write then read computed` | 100 | 3.9 / 7.4 / 14.7 | 1.2 / 2.3 / 4.8 | x24.7 Chromium at n=200 longhands |
| `canvas/fillStyle parse` | 100 | 2.9 / 5.5 / 10.5 | 0.27 / 0.32 / 0.42 | x24.7 Chromium at n=400 |
| `ranges/canvas measureText` | 100 | 1.1 / 2.1 / 4.1 | 0.06 / 0.10 / 0.17 | x24.3 Chromium at n=200 elements |
| `dom/append many args` | 800 | 0.74 / 1.4 / 2.8 | 0.16 / 0.33 / 0.66 | x24.1 Chromium at n=1600 observer |
| `strings/BigInt multiply` | 400 | 0.28 / 0.76 / 2.5 | 0.01 / 0.03 / 0.11 | x24.1 Chromium at n=800 |
| `streams/crypto digest` | 1600 | 0.80 / 1.2 / 2.2 | 0.03 / 0.06 / 0.11 | x23.8 Chromium at n=1600 |
| `single/one class change with *` | 50 | 1.9 / 2.0 / 2.5 | 0.16 / 0.20 / 0.28 | x23.8 Chromium at n=100 elements |
| `regex/lookbehind` | 1600 | 0.67 / 1.3 / 2.6 | 0.03 / 0.06 / 0.11 | x23.8 Chromium at n=1600 |
| `single/one class change with :not(.item)` | 50 | 2.0 / 2.1 / 2.5 | 0.16 / 0.19 / 0.26 | x23.7 Chromium at n=100 elements |
| `strings/template literals` | 1600 | 0.74 / 1.5 / 3.1 | 0.03 / 0.06 / 0.13 | x23.6 Chromium at n=6400 |
| `dom/setAttribute on one` | 100 | 0.53 / 1.0 / 2.1 | 0.02 / 0.06 / 0.14 | x23.2 Chromium at n=100 |
| `single/one class change with :is(.a,.t)` | 50 | 1.9 / 2.1 / 2.7 | 0.15 / 0.21 / 0.25 | x22.7 Chromium at n=100 elements |
| `single/one class change with :where(.odd,.x) :is(.t)` | 50 | 1.9 / 2.0 / 2.5 | 0.18 / 0.23 / 0.29 | x22.5 Chromium at n=100 elements |
| `select/qsa .item ~ .item` | 800 | 0.45 / 1.0 / 1.7 | 0.02 / 0.07 / 1.0 | x22.5 Chromium at n=800 |
| `single/one class change with div div b` | 50 | 1.9 / 2.0 / 2.4 | 0.18 / 0.23 / 0.28 | x22.3 Chromium at n=100 elements |
| `objects/classes` | 400 | 0.71 / 1.4 / 2.9 | 0.04 / 0.07 / 0.13 | x22.2 Chromium at n=1600 |
| `single/one class change with .list .t` | 50 | 1.9 / 2.1 / 2.4 | 0.18 / 0.20 / 0.30 | x21.9 Chromium at n=100 elements |
| `promises/async calls` | 1600 | 0.90 / 1.8 / 3.5 | 0.04 / 0.08 / 0.17 | x21.6 Chromium at n=3200 |
| `single/one class change with .list > .item > .t` | 50 | 2.0 / 2.1 / 2.3 | 0.18 / 0.21 / 0.31 | x21.5 Chromium at n=100 elements |
| `single/one class change with [title$="Z" i]` | 50 | 1.9 / 2.1 / 2.3 | 0.18 / 0.21 / 0.29 | x21.2 Chromium at n=100 elements |
| `events/dispatch, listeners on other types` | 100 | 2.7 / 2.7 / 2.7 | 0.23 / 0.25 / 0.28 | x21.1 Chromium at n=200 deep |
| `relayout/change one in grid dense spans` | 25 | 3.3 / 7.1 / 31.4 | 0.80 / 1.4 / 2.4 | x21.1 Chromium at n=50 elements |
| `single/one class change with .a + .t` | 50 | 1.9 / 2.0 / 2.3 | 0.17 / 0.24 / 0.28 | x21.0 Chromium at n=100 elements |
| `forms/FormData` | 100 | 0.64 / 1.1 / 2.1 | 0.06 / 0.12 / 0.20 | x21.0 Chromium at n=200 quirks |
| `select/qsa .list .t` | 800 | 0.45 / 1.1 / 1.9 | 0.04 / 0.07 / 0.20 | x21.0 Chromium at n=1600 elements |
| `svg/build with createElementNS` | 100 | 1.9 / 3.7 / 7.3 | 0.09 / 0.25 / 0.49 | x20.9 Chromium at n=100 |
| `regex/named groups` | 800 | 0.70 / 1.4 / 2.9 | 0.04 / 0.07 / 0.14 | x20.9 Chromium at n=3200 |
| `single/one class change with [title*="y z"]` | 50 | 1.9 / 2.0 / 2.5 | 0.17 / 0.20 / 0.30 | x20.7 Chromium at n=100 elements |
| `single/one class change with [title~="y"]` | 50 | 2.0 / 2.0 / 2.5 | 0.19 / 0.20 / 0.28 | x20.6 Chromium at n=100 elements |
| `single/one class change with b:only-of-type` | 50 | 2.0 / 2.1 / 2.5 | 0.19 / 0.21 / 0.31 | x20.5 Chromium at n=100 elements |
| `single/one class change with :last-child` | 50 | 2.0 / 2.1 / 2.6 | 0.18 / 0.21 / 0.30 | x20.4 Chromium at n=100 elements |
| `single/one class change with div` | 50 | 2.0 / 2.0 / 2.5 | 0.20 / 0.22 / 0.28 | x20.4 Chromium at n=100 elements |
| `select/qsa .nope .t` | 800 | 0.47 / 1.0 / 1.7 | 0.04 / 0.07 / 0.20 | x20.0 Chromium at n=1600 deep |
| `single/one class change with .item` | 50 | 2.0 / 2.2 / 2.5 | 0.21 / 0.23 / 0.31 | x19.6 Chromium at n=100 elements |
| `events/addEventListener on many` | 100 | 1.5 / 3.0 / 6.0 | 0.17 / 0.32 / 0.70 | x19.6 Chromium at n=200 deep |
| `single/one class change with .item.odd` | 50 | 0.83 / 2.0 / 2.6 | 0.09 / 0.22 / 0.27 | x19.6 Chromium at n=100 elements |
| `single/one class change with :first-child` | 50 | 1.9 / 2.0 / 2.4 | 0.19 / 0.22 / 0.31 | x19.5 Chromium at n=100 elements |
| `dom/children[i] while writing` | 100 | 0.60 / 1.3 / 2.4 | 0.03 / 0.08 / 0.20 | x19.1 Chromium at n=100 |
| `strings/split empty` | 6400 | 0.58 / 1.2 / 2.3 | 0.04 / 0.06 / 0.12 | x18.9 Chromium at n=12800 |
| `cssom/cssRules cssText` | 100 | 3.3 / 6.3 / 14.6 | 0.20 / 0.41 / 0.79 | x18.6 Chromium at n=400 |
| `observers/MutationObserver records` | 100 | 1.1 / 2.1 / 4.3 | 0.08 / 0.11 / 0.27 | x18.6 Chromium at n=200 |
| `single/one class change with [data-i="0"]` | 50 | 1.9 / 1.9 / 2.3 | 0.19 / 0.21 / 0.29 | x18.4 Chromium at n=100 elements |
| `canvas/fillText` | 100 | 6.1 / 11.7 / 22.8 | 0.57 / 0.79 / 1.3 | x18.2 Chromium at n=400 |
| `collections/Set first element queue` | 400 | 0.54 / 1.5 / 4.9 | 0.03 / 0.12 / 0.43 | x18.1 Chromium at n=400 |
| `single/one class change with .item:nth-of-type(2n)` | 50 | 0.85 / 2.0 / 2.4 | 0.11 / 0.27 / 0.36 | x18.1 Chromium at n=100 elements |
| `single/one class change with [data-i]` | 50 | 1.9 / 2.0 / 2.4 | 0.20 / 0.23 / 0.31 | x18.1 Chromium at n=100 elements |
| `props/set animationName` | 25 | 1.9 / 2.3 / 3.5 | 0.11 / 0.23 / 0.45 | x17.9 Chromium at n=25 |
| `relayout/change one in flex wrap` | 25 | 1.9 / 2.6 / 3.3 | 0.92 / 1.1 / 1.7 | x17.5 Chromium at n=50 elements |
| `dom/setAttribute new value` | 100 | 0.54 / 1.1 / 2.1 | 0.03 / 0.07 / 0.16 | x17.4 Chromium at n=100 |
| `promises/then chain` | 800 | 0.61 / 1.2 / 2.4 | 0.04 / 0.07 / 0.14 | x17.3 Chromium at n=800 |
| `storage/localStorage key(i)` | 100 | 0.39 / 1.1 / 3.8 | 0.06 / 0.10 / 0.22 | x17.1 Chromium at n=400 |
| `props/set textTransform` | 25 | 0.60 / 1.1 / 2.3 | 0.14 / 0.28 / 0.69 | x17.0 Chromium at n=50 elements |
| `objects/closures` | 3200 | 0.85 / 1.7 / 3.5 | 0.08 / 0.10 / 0.27 | x17.0 Chromium at n=6400 |
| `objects/Proxy get set` | 800 | 0.64 / 1.3 / 2.5 | 0.04 / 0.08 / 0.15 | x16.8 Chromium at n=1600 |
| `svg/svg text` | 100 | 0.28 / 0.47 / 0.87 | 0.08 / 0.11 / 0.19 | x16.7 Chromium at n=200 elements |
| `typed/toBase64` | 200 | 0.08 / 0.20 / 0.33 | 0.00 / 0.00 / 0.00 | x16.6 Chromium at n=800 |
| `regex/alternation` | 1600 | 0.52 / 1.0 / 2.0 | 0.03 / 0.06 / 0.12 | x16.5 Chromium at n=1600 |
| `forms/select options[i]` | 100 | 0.85 / 2.1 / 6.2 | 0.05 / 0.13 / 0.45 | x16.3 Chromium at n=200 |
| `select/qsa .item.odd` | 800 | 0.47 / 0.95 / 1.7 | 0.04 / 0.07 / 0.20 | x16.0 Chromium at n=1600 deep |
| `dom/DOMParser XML` | 100 | 1.0 / 1.8 / 3.7 | 0.11 / 0.20 / 0.38 | x15.9 Chromium at n=200 quirks |
| `props/set boxSizing` | 25 | 0.60 / 1.1 / 2.2 | 0.12 / 0.26 / 0.49 | x15.8 Chromium at n=50 elements |
| `arrays/indexOf miss` | 12800 | 0.40 / 0.77 / 1.6 | 0.03 / 0.16 / 0.24 | x15.6 Chromium at n=12800 |
| `editing/insertHTML` | 25 | 16.2 / 31.9 / 66.5 | 3.1 / 3.7 / 4.3 | x15.5 Chromium at n=100 |
| `dom/innerText write` | 100 | 0.32 / 0.65 / 1.2 | 0.05 / 0.09 / 0.21 | x15.2 Chromium at n=200 observer |
| `observers/many MutationObservers` | 25 | 0.53 / 1.3 / 3.8 | 0.05 / 0.10 / 0.25 | x15.1 Chromium at n=100 |
| `canvas/shadows` | 100 | 8.4 / 16.1 / 30.2 | 0.92 / 1.3 / 2.0 | x15.1 Chromium at n=400 |
| `forms/form.elements by index` | 100 | 0.92 / 1.8 / 3.6 | 0.07 / 0.16 / 0.43 | x14.9 Chromium at n=200 quirks |
| `props/set tableLayout` | 25 | 0.63 / 1.2 / 2.2 | 0.12 / 0.28 / 0.49 | x14.7 Chromium at n=50 elements |
| `strings/padStart repeat` | 800 | 0.44 / 1.0 / 2.4 | 0.05 / 0.08 / 0.17 | x14.4 Chromium at n=3200 |
| `props/set counterIncrement` | 25 | 0.73 / 1.3 / 2.4 | 0.10 / 0.19 / 0.36 | x14.4 Chromium at n=50 elements |
| `single/one class change with .item:nth-child(2n)` | 50 | 0.79 / 2.0 / 2.4 | 0.10 / 0.27 / 0.44 | x14.4 Chromium at n=100 elements |
| `props/set transitionDuration` | 25 | 0.74 / 1.4 / 2.6 | 0.06 / 0.11 / 0.24 | x14.2 Chromium at n=50 quirks |
| `editing/textarea insertText` | 100 | 3.5 / 3.6 / 3.9 | 1.1 / 1.7 / 2.8 | x14.2 Chromium at n=200 elements |
| `props/set flexGrow` | 25 | 0.60 / 1.1 / 2.1 | 0.13 / 0.25 / 0.52 | x14.2 Chromium at n=50 elements |
| `props/set clear` | 25 | 0.59 / 1.0 / 2.1 | 0.12 / 0.24 / 0.47 | x14.2 Chromium at n=50 elements |
| `relayout/change one in content-visibility` | 25 | 0.93 / 1.3 / 2.0 | 0.28 / 0.37 / 0.50 | x14.0 Chromium at n=50 quirks |
| `forms/input.value write` | 100 | 0.95 / 1.9 / 3.8 | 0.08 / 0.14 / 0.31 | x13.6 Chromium at n=200 |
| `events/CustomEvent detail` | 100 | 1.6 / 3.2 / 6.2 | 0.12 / 0.23 / 0.46 | x13.6 Chromium at n=200 |
| `props/set paddingLeft` | 25 | 0.62 / 1.2 / 2.2 | 0.12 / 0.26 / 0.49 | x13.3 Chromium at n=50 elements |
| `strings/replace callback` | 800 | 0.58 / 1.2 / 2.3 | 0.04 / 0.09 / 0.18 | x13.2 Chromium at n=1600 |
| `props/set verticalAlign` | 25 | 0.61 / 1.2 / 2.1 | 0.13 / 0.22 / 0.48 | x13.1 Chromium at n=50 elements |
| `props/set width` | 25 | 0.60 / 1.1 / 2.1 | 0.12 / 0.24 / 0.45 | x13.1 Chromium at n=50 elements |
| `props/set minWidth` | 25 | 0.63 / 1.2 / 2.2 | 0.11 / 0.24 / 0.45 | x12.9 Chromium at n=50 elements |
| `props/set marginTop` | 25 | 0.63 / 1.1 / 2.2 | 0.12 / 0.30 / 0.57 | x12.9 Chromium at n=50 elements |
| `props/set maxHeight` | 25 | 0.63 / 1.1 / 2.2 | 0.12 / 0.28 / 0.54 | x12.9 Chromium at n=50 elements |
| `select/qsa .item:nth-child(2n)` | 800 | 0.50 / 0.85 / 1.6 | 0.04 / 0.07 / 0.20 | x12.7 Chromium at n=1600 |
| `cssrules/media query flips rules` | 50 | 2.7 / 2.8 / 3.0 | 0.21 / 0.38 / 0.70 | x12.7 Chromium at n=50 |
| `dom/custom elements` | 100 | 3.7 / 7.3 / 13.9 | 0.30 / 0.61 / 1.3 | x12.6 Chromium at n=200 quirks |
| `props/set wordBreak` | 25 | 0.62 / 1.1 / 2.3 | 0.12 / 0.24 / 0.68 | x12.6 Chromium at n=50 elements |
| `props/set order` | 25 | 0.66 / 1.3 / 2.2 | 0.11 / 0.26 / 0.45 | x12.6 Chromium at n=50 elements |
| `dom/append fragment` | 6400 | 0.59 / 1.1 / 2.2 | 1.4 / 3.1 / 6.3 | x12.5 Chromium at n=12800 observer |
| `dom/append` | 3200 | 0.59 / 0.93 / 1.6 | 1.1 / 2.2 / 4.9 | x12.5 Chromium at n=6400 observer |
| `select/qsa :lang(en).item` | 800 | 0.75 / 1.3 / 2.5 | 0.08 / 0.10 / 0.30 | x12.5 Chromium at n=1600 |
| `props/set textIndent` | 25 | 0.59 / 1.1 / 2.2 | 0.14 / 0.28 / 0.63 | x12.5 Chromium at n=50 elements |
| `props/set backgroundColor` | 25 | 0.54 / 1.0 / 2.1 | 0.05 / 0.10 / 0.21 | x12.5 Chromium at n=50 elements |
| `props/set height` | 25 | 0.64 / 1.1 / 2.1 | 0.12 / 0.27 / 0.52 | x12.4 Chromium at n=50 elements |
| `props/set fontFamily` | 25 | 0.59 / 1.2 / 2.1 | 0.14 / 0.30 / 0.69 | x12.4 Chromium at n=50 elements |
| `cssom/matchMedia` | 100 | 1.7 / 3.3 / 6.5 | 0.14 / 0.28 / 0.58 | x12.3 Chromium at n=100 |
| `dom/contains` | 800 | 0.49 / 0.98 / 1.9 | 0.09 / 0.08 / 0.20 | x12.2 Chromium at n=1600 |
| `observers/MutationObserver takeRecords` | 100 | 0.95 / 2.0 / 3.7 | 0.09 / 0.19 / 0.36 | x12.1 Chromium at n=200 quirks |
| `props/set fontWeight` | 25 | 0.90 / 1.7 / 2.4 | 0.14 / 0.30 / 0.59 | x12.1 Chromium at n=50 elements |
| `props/set lineHeight` | 25 | 0.59 / 1.1 / 2.1 | 0.12 / 0.24 / 0.58 | x12.0 Chromium at n=50 elements |
| `dom/NodeIterator` | 800 | 0.53 / 1.1 / 2.2 | 0.04 / 0.10 / 0.20 | x12.0 Chromium at n=800 |
| `props/set aspectRatio` | 25 | 0.77 / 1.2 / 2.4 | 0.13 / 0.28 / 0.51 | x12.0 Chromium at n=50 elements |
| `promises/async generator` | 400 | 0.51 / 1.0 / 2.1 | 0.05 / 0.09 / 0.17 | x12.0 Chromium at n=1600 |
| `props/set borderTopWidth` | 25 | 0.61 / 1.1 / 2.3 | 0.12 / 0.30 / 0.57 | x11.9 Chromium at n=50 elements |
| `promises/returned promise nesting` | 800 | 0.66 / 1.2 / 2.5 | 0.06 / 0.11 / 0.25 | x11.9 Chromium at n=800 |
| `props/set textAlign` | 25 | 0.61 / 1.1 / 2.1 | 0.12 / 0.26 / 0.48 | x11.9 Chromium at n=50 elements |
| `cssrules/transitions start` | 25 | 2.8 / 5.1 / 9.9 | 0.47 / 0.73 / 1.3 | x11.9 Chromium at n=50 vars |
| `props/set whiteSpaceCollapse` | 25 | 0.63 / 1.2 / 2.1 | 0.14 / 0.27 / 0.51 | x11.7 Chromium at n=50 elements |
| `props/set alignSelf` | 25 | 0.61 / 1.1 / 2.1 | 0.12 / 0.29 / 0.44 | x11.7 Chromium at n=50 elements |
| `typed/float sum` | 12800 | 0.20 / 0.41 / 0.81 | 0.02 / 0.03 / 0.07 | x11.7 Chromium at n=25600 |
| `props/set outlineOffset` | 25 | 0.52 / 1.0 / 1.9 | 0.05 / 0.10 / 0.19 | x11.7 Chromium at n=50 quirks |
| `dom/XMLSerializer` | 100 | 0.66 / 1.3 / 2.5 | 0.06 / 0.12 / 0.24 | x11.6 Chromium at n=200 elements |
| `dom/getElementById after insert` | 200 | 1.3 / 2.6 / 4.9 | 0.18 / 0.36 / 0.86 | x11.5 Chromium at n=400 observer |
| `props/set listStyleType` | 25 | 0.60 / 1.1 / 2.1 | 0.13 / 0.26 / 0.52 | x11.5 Chromium at n=50 elements |
| `regex/backreference` | 3200 | 0.46 / 0.87 / 1.7 | 0.04 / 0.08 / 0.15 | x11.5 Chromium at n=3200 |
| `props/set gridColumnStart` | 25 | 0.64 / 1.4 / 2.3 | 0.13 / 0.26 / 0.49 | x11.5 Chromium at n=50 elements |
| `dom/splitText` | 100 | 0.51 / 0.98 / 2.0 | 0.05 / 0.09 / 0.20 | x11.4 Chromium at n=200 quirks |
| `strings/number toString and parse` | 800 | 0.90 / 1.8 / 3.8 | 0.08 / 0.16 / 0.33 | x11.4 Chromium at n=1600 |
| `events/inline handler attributes` | 100 | 7.9 / 15.4 / 30.9 | 1.3 / 2.6 / 5.1 | x11.3 Chromium at n=200 deep |
| `relayout/change one in columns` | 25 | 2.2 / 2.9 / 4.1 | 1.3 / 1.9 / 3.2 | x11.3 Chromium at n=50 elements |
| `forms/focus each` | 25 | 18.0 / 43.5 / 119 | 6.8 / 21.9 / 77.1 | x11.2 Chromium at n=50 elements |
| `regex/matchAll` | 800 | 0.65 / 1.3 / 2.5 | 0.06 / 0.12 / 0.24 | x11.2 Chromium at n=1600 |
| `cssom/computed custom property` | 100 | 0.70 / 1.1 / 2.1 | 0.17 / 0.33 / 0.61 | x11.1 Chromium at n=200 elements |
| `typed/resizable buffer` | 400 | 1.0 / 1.9 / 3.8 | 0.09 / 0.18 / 0.36 | x11.0 Chromium at n=400 |
| `relayout/change one in flex row` | 25 | 2.0 / 2.5 / 3.2 | 0.97 / 2.1 / 0.87 | x10.9 Chromium at n=50 elements |
| `canvas/arcs` | 100 | 8.8 / 16.8 / 33.1 | 1.2 / 1.8 / 3.0 | x10.9 Chromium at n=400 |
| `objects/many small objects` | 6400 | 0.46 / 0.95 / 1.9 | 0.05 / 0.10 / 0.18 | x10.8 Chromium at n=25600 |
| `promises/many thens on one` | 400 | 0.43 / 0.88 / 1.8 | 0.04 / 0.08 / 0.17 | x10.8 Chromium at n=800 |
| `typed/fill loop` | 12800 | 0.21 / 0.43 / 0.85 | 0.02 / 0.04 / 0.08 | x10.8 Chromium at n=25600 |
| `promises/Promise.all` | 800 | 0.83 / 1.6 / 3.4 | 0.08 / 0.15 / 0.33 | x10.7 Chromium at n=1600 |
| `strings/Intl.Segmenter` | 100 | 0.42 / 0.85 / 1.7 | 0.05 / 0.09 / 0.16 | x10.7 Chromium at n=400 |
| `dom/innerHTML write` | 400 | 1.0 / 1.9 / 3.9 | 0.34 / 0.68 / 1.2 | x10.6 Chromium at n=800 observer |
| `props/set pointerEvents` | 25 | 0.49 / 0.90 / 1.7 | 0.05 / 0.09 / 0.20 | x10.6 Chromium at n=50 elements |
| `props/set letterSpacing` | 25 | 0.60 / 1.0 / 2.1 | 0.18 / 0.32 / 0.76 | x10.5 Chromium at n=50 elements |
| `canvas/filter blur` | 7 | 28.6 / 57.4 / 114 | 3.2 / 5.6 / 10.8 | x10.5 Chromium at n=28 |
| `props/set cursor` | 25 | 0.50 / 0.88 / 1.8 | 0.05 / 0.10 / 0.22 | x10.5 Chromium at n=50 quirks |
| `select/qsa .item + .item` | 800 | 0.48 / 1.1 / 1.6 | 0.05 / 0.10 / 0.25 | x10.5 Chromium at n=1600 |
| `geometry/read layout after each text change` | 20 | 0.29 / 0.71 / 2.0 | 0.33 / 0.95 / 2.8 | x10.5 Chromium at n=40 elements |
| `dom/prepend` | 100 | 0.41 / 0.83 / 1.8 | 0.05 / 0.10 / 0.20 | x10.4 Chromium at n=200 quirks |
| `canvas/gradients` | 100 | 4.8 / 9.4 / 18.0 | 0.62 / 0.92 / 1.9 | x10.3 Chromium at n=200 |
| `objects/integer keys` | 800 | 0.45 / 0.97 / 2.1 | 0.05 / 0.09 / 0.23 | x10.2 Chromium at n=1600 |
| `dom/insertAdjacentHTML beforeend` | 100 | 0.65 / 1.3 / 2.5 | 0.09 / 0.18 / 0.37 | x10.2 Chromium at n=200 observer |
| `canvas/fillRect` | 100 | 1.4 / 2.5 / 4.5 | 0.27 / 0.33 / 0.44 | x10.2 Chromium at n=400 |
| `props/set writingMode` | 25 | 0.76 / 1.4 / 2.7 | 0.17 / 0.32 / 0.88 | x10.1 Chromium at n=50 elements |
| `strings/toLocaleString` | 200 | 0.69 / 1.4 / 2.8 | 0.07 / 0.14 / 0.28 | x10.1 Chromium at n=800 |
| `arrays/flatMap` | 1600 | 0.64 / 1.3 / 2.6 | 0.06 / 0.13 / 0.28 | x10.0 Chromium at n=1600 |
| `json/stringify deep` | 320 | 0.07 / 0.17 / 0.45 | 0.01 / 0.02 / 0.05 | x10.0 Chromium at n=1280 |
| `dom/className write` | 1600 | 0.49 / 0.98 / 2.0 | 0.42 / 0.85 / 1.7 | x10.0 Chromium at n=3200 observer |
| `editing/delete backwards` | 10 | 8.7 / 16.8 / 33.6 | 0.92 / 1.7 / 3.4 | x9.9 Chromium at n=20 elements |
| `relayout/change one in grid auto columns` | 25 | 2.1 / 2.8 / 4.0 | 1.1 / 2.4 / 4.7 | x9.8 Chromium at n=50 elements |
| `props/set fontStyle` | 25 | 0.66 / 1.1 / 2.3 | 0.14 / 0.29 / 0.56 | x9.7 Chromium at n=50 elements |
| `dom/sort rows by append` | 100 | 1.2 / 2.4 / 5.2 | 0.15 / 0.28 / 0.59 | x9.7 Chromium at n=200 quirks |
| `relayout/change one in overflow scrollers` | 25 | 0.85 / 1.2 / 1.7 | 0.32 / 0.35 / 0.52 | x9.6 Chromium at n=50 quirks |
| `props/set boxShadow` | 25 | 0.64 / 1.1 / 2.3 | 0.09 / 0.18 / 0.32 | x9.5 Chromium at n=50 quirks |
| `props/set backgroundImage` | 25 | 0.66 / 1.3 / 2.3 | 0.15 / 0.18 / 0.38 | x9.5 Chromium at n=50 elements |
| `dom/innerHTML += ` | 20 | 1.2 / 4.3 / 16.0 | 0.13 / 0.45 / 1.7 | x9.5 Chromium at n=40 |
| `props/set textDecorationLine` | 25 | 0.50 / 0.95 / 1.7 | 0.07 / 0.13 / 0.24 | x9.4 Chromium at n=50 quirks |
| `ranges/range deleteContents` | 100 | 0.81 / 2.2 / 7.1 | 0.22 / 0.39 / 0.77 | x9.3 Chromium at n=200 quirks |
| `objects/structuredClone` | 100 | 0.44 / 0.87 / 1.7 | 0.05 / 0.10 / 0.19 | x9.2 Chromium at n=400 |
| `cssom/insertRule then read layout` | 10 | 1.8 / 3.7 / 8.5 | 0.22 / 0.48 / 1.1 | x9.2 Chromium at n=20 vars |
| `canvas/clip` | 100 | 29.4 / 58.5 / 116 | 3.8 / 6.5 / 12.7 | x9.1 Chromium at n=400 |
| `arrays/sort sorted` | 6400 | 0.67 / 1.4 / 3.2 | 0.09 / 0.18 / 0.35 | x9.1 Chromium at n=25600 |
| `props/set wordSpacing` | 25 | 0.58 / 1.0 / 2.1 | 0.19 / 0.34 / 0.79 | x9.1 Chromium at n=50 elements |
| `regex/unicode` | 3200 | 0.65 / 1.3 / 2.6 | 0.07 / 0.14 / 0.30 | x9.0 Chromium at n=3200 |
| `ranges/highlights` | 100 | 0.50 / 0.95 / 1.9 | 0.06 / 0.15 / 0.24 | x9.0 Chromium at n=100 |
| `strings/btoa atob` | 12800 | 0.59 / 1.2 / 2.6 | 0.07 / 0.23 / 0.48 | x9.0 Chromium at n=12800 |
| `cssom/many style elements, layout after each` | 5 | 0.79 / 1.4 / 3.0 | 0.10 / 0.21 / 0.44 | x8.9 Chromium at n=10 vars |
| `relayout/change one in percent heights` | 25 | 0.68 / 0.87 / 1.2 | 0.26 / 0.35 / 0.49 | x8.9 Chromium at n=50 elements |
| `arrays/arguments and apply` | 12800 | 0.49 / 0.80 / 0.80 | 0.06 / 0.10 / 0.09 | x8.8 Chromium at n=51200 |
| `props/set color` | 25 | 0.52 / 0.97 / 1.9 | 0.06 / 0.13 / 0.25 | x8.8 Chromium at n=50 quirks |
| `arrays/pop` | 12800 | 0.25 / 0.50 / 1.0 | 0.03 / 0.06 / 0.12 | x8.8 Chromium at n=25600 heap |
| `promises/await loop` | 1600 | 0.52 / 1.1 / 2.1 | 0.06 / 0.13 / 0.24 | x8.8 Chromium at n=3200 |
| `collections/Map forEach while deleting` | 1600 | 0.48 / 0.98 / 2.0 | 0.05 / 0.13 / 0.28 | x8.8 Chromium at n=1600 |
| `workers/round trips` | 10 | 4.3 / 7.7 / 16.6 | 0.50 / 0.97 / 1.9 | x8.7 Chromium at n=40 |
| `nested/nested percent` | 16 | 0.74 / 1.5 / 4.4 | 0.19 / 0.29 / 0.50 | x8.7 Chromium at n=64 |
| `dom/getElementById missing` | 400 | 0.52 / 1.1 / 2.2 | 0.06 / 0.17 / 0.45 | x8.7 Chromium at n=400 |
| `json/stringify objects` | 1600 | 0.77 / 1.6 / 3.1 | 0.09 / 0.20 / 0.47 | x8.6 Chromium at n=1600 |
| `strings/Intl.Segmenter words` | 200 | 0.48 / 1.0 / 1.8 | 0.07 / 0.12 / 0.22 | x8.6 Chromium at n=400 |
| `nested/nested block` | 4 | 0.35 / 0.57 / 1.4 | 0.12 / 0.12 / 0.17 | x8.5 Chromium at n=16 |
| `select/qsa .a + .t` | 800 | 0.45 / 1.0 / 1.7 | 0.10 / 0.13 / 0.25 | x8.5 Chromium at n=1600 deep |
| `select/qsa .list > .item > .t` | 800 | 0.50 / 1.1 / 1.7 | 0.13 / 0.17 / 0.30 | x8.5 Chromium at n=1600 deep |
| `arrays/reduce with spread` | 200 | 0.32 / 1.3 / 4.8 | 0.04 / 0.16 / 0.57 | x8.4 Chromium at n=200 |
| `arrays/length truncation` | 3200 | 0.73 / 1.4 / 2.9 | 0.09 / 0.19 / 0.37 | x8.4 Chromium at n=3200 |
| `dom/reverse by moving` | 100 | 0.80 / 1.6 / 3.9 | 0.13 / 0.25 / 0.46 | x8.4 Chromium at n=400 |
| `relayout/change one in block` | 25 | 0.58 / 0.66 / 0.79 | 0.24 / 0.33 / 0.47 | x8.3 Chromium at n=50 elements |
| `collections/Map as LRU` | 400 | 0.44 / 1.4 / 4.7 | 0.05 / 0.20 / 0.73 | x8.2 Chromium at n=400 |
| `json/parse numbers` | 3200 | 0.57 / 1.1 / 2.2 | 0.07 / 0.14 / 0.29 | x8.2 Chromium at n=3200 |
| `dom/importNode template` | 100 | 1.4 / 2.7 / 5.4 | 0.19 / 0.36 / 0.70 | x8.2 Chromium at n=200 deep |
| `events/add and remove listeners` | 100 | 0.68 / 2.0 / 6.2 | 0.08 / 0.25 / 0.85 | x8.1 Chromium at n=100 |
| `cssrules/keyframe animations start` | 25 | 3.3 / 6.3 / 12.0 | 0.61 / 1.1 / 2.2 | x8.0 Chromium at n=50 quirks |
| `props/set display` | 25 | 0.70 / 1.2 / 2.2 | 0.22 / 0.43 / 1.0 | x8.0 Chromium at n=50 elements |
| `select/qsa :not(.item)` | 800 | 0.58 / 1.0 / 2.4 | 0.15 / 0.20 / 0.30 | x8.0 Chromium at n=3200 |
| `select/qsa *` | 800 | 0.20 / 0.37 / 0.85 | 0.04 / 0.07 / 0.20 | x8.0 Chromium at n=1600 deep |
| `strings/toLowerCase non-ASCII` | 3200 | 0.46 / 0.93 / 1.9 | 0.06 / 0.12 / 0.24 | x8.0 Chromium at n=3200 |
| `arrays/sort default` | 800 | 0.97 / 2.0 / 4.1 | 0.12 / 0.27 / 0.61 | x7.9 Chromium at n=800 |
| `editing/insertParagraph` | 10 | 7.5 / 14.9 / 30.1 | 0.95 / 2.0 / 4.1 | x7.9 Chromium at n=10 |
| `regex/anchored trim regex` | 12800 | 0.08 / 0.16 / 0.32 | 0.01 / 0.02 / 0.04 | x7.9 Chromium at n=51200 |
| `events/postMessage round trips` | 100 | 3.8 / 5.8 / 13.4 | 0.54 / 1.1 / 2.1 | x7.9 Chromium at n=200 deep |
| `props/set direction` | 25 | 0.59 / 1.1 / 2.3 | 0.17 / 0.38 / 0.69 | x7.8 Chromium at n=50 elements |
| `forms/textarea.value append` | 100 | 0.73 / 1.5 / 2.9 | 0.09 / 0.23 / 0.53 | x7.7 Chromium at n=100 |
| `regex/multiline` | 6400 | 0.74 / 1.5 / 3.0 | 0.10 / 0.20 / 0.40 | x7.6 Chromium at n=12800 |
| `relayout/change one in table` | 25 | 3.9 / 6.0 / 10.7 | 2.0 / 3.8 / 7.4 | x7.6 Chromium at n=50 elements |
| `arrays/2d grid` | 1600 | 0.76 / 1.5 / 3.1 | 0.12 / 0.25 / 0.42 | x7.4 Chromium at n=6400 |
| `canvas/font writes` | 100 | 1.3 / 2.1 / 4.0 | 0.32 / 0.39 / 0.54 | x7.3 Chromium at n=400 |
| `dom/replaceWith each` | 100 | 0.90 / 1.8 / 3.0 | 0.13 / 0.26 / 0.48 | x7.3 Chromium at n=200 quirks |
| `arrays/destructure rest` | 1600 | 0.95 / 1.9 / 3.8 | 0.14 / 0.31 / 0.52 | x7.2 Chromium at n=6400 |
| `cssrules/element.animate` | 25 | 2.5 / 4.8 / 9.5 | 0.52 / 0.79 / 1.4 | x7.1 Chromium at n=50 quirks |
| `strings/s[i] loop, astral` | 12800 | 0.76 / 1.5 / 2.9 | 0.11 / 0.21 / 0.42 | x7.1 Chromium at n=51200 |
| `relayout/change one in fit-content children` | 25 | 0.74 / 0.97 / 1.2 | 0.31 / 0.47 / 0.76 | x7.1 Chromium at n=50 quirks |
| `dom/appendData` | 400 | 0.44 / 1.0 / 2.0 | 0.08 / 0.15 / 0.32 | x7.1 Chromium at n=800 elements |
| `canvas/many small strokes` | 100 | 1.5 / 2.7 / 4.9 | 0.36 / 0.48 / 0.69 | x7.1 Chromium at n=400 |
| `collections/WeakRef` | 800 | 0.83 / 1.6 / 3.1 | 0.12 / 0.23 / 0.45 | x7.0 Chromium at n=3200 |
| `canvas/Path2D` | 100 | 1.2 / 1.6 / 2.3 | 0.25 / 0.28 / 0.33 | x7.0 Chromium at n=400 |
| `select/qsa :hover .t` | 800 | 0.48 / 1.0 / 1.7 | 0.10 / 0.20 / 0.40 | x7.0 Chromium at n=1600 elements |
| `props/set columnCount` | 25 | 0.77 / 1.3 / 2.4 | 0.25 / 0.51 / 1.1 | x7.0 Chromium at n=50 elements |
| `cssom/many style elements` | 40 | 0.97 / 1.8 / 3.3 | 0.14 / 0.30 / 0.76 | x7.0 Chromium at n=40 |
| `objects/groupBy` | 6400 | 0.98 / 2.0 / 3.9 | 0.14 / 0.29 / 0.57 | x6.9 Chromium at n=6400 |
| `dom/live getElementsByClassName loop` | 1600 | 0.28 / 0.43 / 0.85 | 0.14 / 0.25 / 0.50 | x6.7 Chromium at n=3200 quirks |
| `relayout/change one in table collapsed borders` | 25 | 3.9 / 6.1 / 11.0 | 1.9 / 4.1 / 7.6 | x6.6 Chromium at n=50 elements |
| `svg/getBBox each` | 100 | 0.51 / 0.98 / 1.9 | 0.08 / 0.15 / 0.31 | x6.6 Chromium at n=200 |
| `dom/classList many` | 50 | 0.76 / 2.7 / 11.8 | 0.12 / 0.58 / 3.4 | x6.5 Chromium at n=50 |
| `regex/unicode sets` | 3200 | 0.54 / 1.1 / 2.1 | 0.09 / 0.17 / 0.36 | x6.5 Chromium at n=6400 |
| `canvas/one path many segments` | 100 | 1.1 / 1.6 / 2.2 | 0.23 / 0.28 / 0.35 | x6.4 Chromium at n=400 |
| `strings/s[i] loop, non-ASCII` | 6400 | 0.40 / 0.83 / 1.7 | 0.07 / 0.13 / 0.26 | x6.3 Chromium at n=25600 |
| `select/qsa .item:nth-last-child(2n)` | 800 | 0.50 / 0.85 / 1.7 | 0.12 / 0.23 / 0.50 | x6.3 Chromium at n=1600 deep |
| `cssrules/nested layers and scopes` | 200 | 0.69 / 1.1 / 2.5 | 0.11 / 0.23 / 0.55 | x6.3 Chromium at n=200 |
| `dom/compareDocumentPosition` | 1600 | 0.50 / 1.00 / 1.9 | 0.08 / 0.27 / 0.40 | x6.2 Chromium at n=1600 |
| `strings/toFixed` | 1600 | 0.87 / 1.7 / 3.6 | 0.14 / 0.29 / 0.58 | x6.2 Chromium at n=1600 |
| `cssom/style shorthand read` | 100 | 0.84 / 1.6 / 3.1 | 0.16 / 0.31 / 0.61 | x6.1 Chromium at n=200 quirks |
| `props/set float` | 25 | 0.60 / 1.1 / 2.1 | 0.14 / 0.32 / 0.64 | x6.0 Chromium at n=50 elements |
| `promises/Promise.race with a long-lived promise` | 400 | 0.57 / 1.2 / 2.3 | 0.10 / 0.20 / 0.43 | x6.0 Chromium at n=800 |
| `dom/live list while appending` | 100 | 0.90 / 2.7 / 8.6 | 0.22 / 0.66 / 2.2 | x5.9 Chromium at n=200 observer |
| `dom/removeChild first` | 200 | 0.76 / 1.6 / 2.4 | 0.14 / 0.35 / 0.60 | x5.9 Chromium at n=400 elements |
| `canvas/save restore` | 100 | 0.98 / 1.8 / 2.9 | 0.29 / 0.38 / 0.49 | x5.9 Chromium at n=400 |
| `ranges/selection modify by line` | 12800 | 0.43 / 0.53 / 0.85 | 2.2 / 4.3 / 8.3 | x5.9 Chromium at n=25600 elements |
| `dom/TreeWalker` | 1600 | 0.87 / 1.7 / 3.4 | 0.15 / 0.37 / 0.60 | x5.8 Chromium at n=1600 |
| `cssrules/variable chain` | 320 | 0.52 / 1.6 / 5.4 | 0.25 / 0.64 / 2.4 | x5.8 Chromium at n=640 elements |
| `events/many listeners on one` | 100 | 1.0 / 2.7 / 7.7 | 0.20 / 0.47 / 1.4 | x5.8 Chromium at n=200 |
| `geometry/scrollHeight` | 200 | 0.42 / 0.81 / 1.6 | 0.07 / 0.15 / 0.34 | x5.7 Chromium at n=200 |
| `dom/remove each` | 200 | 0.69 / 1.5 / 2.2 | 0.13 / 0.27 / 0.52 | x5.6 Chromium at n=400 |
| `streams/ReadableStream read` | 100 | 1.0 / 2.0 / 3.8 | 0.19 / 0.36 / 0.69 | x5.6 Chromium at n=100 |
| `restyle/restyle .item:nth-child(2n of .item)` | 50 | 0.39 / 0.85 / 2.0 | 0.17 / 0.31 / 0.52 | x5.4 Chromium at n=100 quirks |
| `canvas/save deep` | 100 | 0.88 / 1.4 / 2.2 | 0.28 / 0.31 / 0.41 | x5.4 Chromium at n=400 |
| `dom/innerHTML nested deep` | 160 | 0.12 / 0.25 / 0.67 | 0.02 / 0.05 / 1.4 | x5.4 Chromium at n=320 observer |
| `nested/nested flex column` | 8 | 0.58 / 0.85 / 1.3 | 0.16 / 0.23 / 0.38 | x5.4 Chromium at n=16 quirks |
| `select/qsa :is(.a,.t)` | 800 | 0.57 / 1.0 / 2.4 | 0.12 / 0.23 / 0.50 | x5.3 Chromium at n=1600 deep |
| `streams/TransformStream pipe` | 100 | 5.2 / 10.1 / 19.5 | 1.0 / 2.0 / 3.8 | x5.1 Chromium at n=200 |
| `arrays/flat` | 12800 | 0.92 / 1.8 / 3.8 | 0.22 / 0.36 / 0.76 | x5.0 Chromium at n=25600 |
| `editing/bold a big selection` | 25 | 11.0 / 23.1 / 52.8 | 2.2 / 5.4 / 13.5 | x5.0 Chromium at n=25 |

## Unconfirmed

Flagged in the first pass and gone in the rerun. Most are noise or sit near a limit.

- `select/qsa .item:nth-of-type(2n)`: x6.7 Chromium at n=1600 deep
- `select/qsa .list:has(.nope)`: x7.0 Chromium at n=1600 deep
- `restyle/restyle .item.odd`: x1.6 with quirks (Chromium x0.9)
- `restyle/restyle .item + .item`: x2.6 with quirks (Chromium x1.0); x5.9 Chromium at n=200 quirks
- `restyle/restyle [title*="y z"]`: x3.8 with quirks (Chromium x0.8); x8.0 Chromium at n=200 quirks
- `restyle/restyle [title$="Z" i]`: x3.5 with quirks (Chromium x1.1); x8.4 Chromium at n=100 quirks
- `restyle/restyle :lang(en).item`: x1.8 with quirks (Chromium x1.0)
- `restyle/restyle :is(.a,.t)`: x6.7 Chromium at n=50
- `restyle/restyle :where(.odd,.x) :is(.t)`: x1.8 with quirks (Chromium x1.2)
- `restyle/restyle .item:has(> .a + .t)`: x1.7 with quirks (Chromium x1.1)
- `restyle/restyle .item:has(+ .item)`: x4.1 with quirks (Chromium x1.2); x7.2 Chromium at n=100 quirks
- `restyle/restyle .item:has(~ .item)`: x4.0 with quirks (Chromium x1.1); x5.8 Chromium at n=100 quirks
- `dom/cloneNode deep`: n x4 costs x7.8 (Chromium x2.9)
- `dom/innerHTML read`: no answer in 8 s at n=400
- `dom/attributes[i]`: x1.7 with quirks (Chromium x1.1)
- `dom/attachShadow`: x5.4 Chromium at n=400
- `events/setTimeout 0 burst`: x1.7 with deep (Chromium x1.0)
- `observers/IntersectionObserver`: x2.6 with elements (Chromium x0.4); x2.2 with quirks (Chromium x0.4)
- `canvas/fill one complex path`: x5.1 Chromium at n=100
- `canvas/isPointInPath`: x5.4 Chromium at n=400
- `paint/box shadows`: n x4 costs x81.1 (Chromium x1.0)
- `objects/defineProperty`: n x4 costs x19.8 (Chromium x4.4)
- `nested/nested flex`: x2.4 with quirks (Chromium x0.8)
- `nested/nested fit-content`: x2.3 with quirks (Chromium x0.9)
- `nested/nested float`: x1.8 with quirks (Chromium x1.0)
- `nested/nested table`: x2.3 with quirks (Chromium x0.8)
- `nested/nested table-cell`: x1.7 with quirks (Chromium x0.8)
- `nested/nested columns`: x3.3 with quirks (Chromium x1.2); x7.2 Chromium at n=2 quirks
- `nested/nested container`: x1.9 with quirks (Chromium x1.1)
- `text/plain words break-word`: x1.6 with quirks (Chromium x0.9)
- `ranges/range getClientRects`: x1.8 with quirks (Chromium x1.0)
- `editing/insertText in a big editor`: x2.6 with quirks (Chromium x1.5)
