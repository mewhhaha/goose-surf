# Where Playwright's time goes

OPEN.md row 1 and the trace of row 4, on 352611c. Nothing in `src/` is changed here. `findings.json` has the details,
`dropped.md` what brought nothing.

## In short

The click is close to Chromium. Finding the element is about 9 times slower, and that is Playwright's own script running in
our interpreter. It reads DOM properties of every element several times a search, and in an isolated world each such read
leaves the fast loop. A trial of about 70 lines makes role searches 12 to 17% faster, text searches 18 to 21% and
`ariaSnapshot` about 11%. A second trial of 3 lines brings clicks by role to -17% in total. The trace gains nothing.
No small change brings these cases to Chromium's level.

## Times

Median of 5 (fastest to slowest), taking turns, alone on the machine. 20 actions on 500 rows unless said.

| case | base | trial 1 | trials 1 + 2 | Chromium |
| --- | --- | --- | --- | --- |
| getByRole().click() | 1844 (1671-1910) | 1728 (1628-1823) | 1537 (1494-1818) | 950 |
| role search without click | 974 (957-1200) | 852 (809-881) | 798 (787-916) | 113 |
| getByText() | 394 (379-424) | 311 (298-328) | 338 (332-369) | 69 |
| ariaSnapshot(), 2,000 rows | 2808 (2395-3014) | 2486 (2298-2525) | 2355 (2231-3068) | 441 |
| fill | 383 (345-412) | 360 (348-389) | 363 (339-393) | 191 |
| 10 clicks, trace with snapshots | 1066 (1028-1181) | 1059 (976-1081) | 1014 (993-1148) | 495 |
| textContent of 50 rows, one by one | 275 (255-291) | | | 119 |
| click by test id | 745 (744-771) | | | 663 |

The last two rows are from an earlier round. Differences under 7% are noise; `ariaSnapshot` scatters more than that.

## What runs

Times from the profiler build, which is slower. "With calls" includes what the function calls.

| case | function of Playwright | calls | own ms | with calls | of |
| --- | --- | --- | --- | --- | --- |
| role | getExplicitAriaRole | 96,960 | 257 | 361 | 1315 |
| role | getImplicitAriaRole | 24,620 | 95 | 700 | 1315 |
| role | elementSafeTagName | 178,000 | 90 | 236 | 1315 |
| role | parentElementOrShadowHost | 92,920 | 99 | 123 | 1315 |
| role | getElementComputedStyle | 20,240 | 55 | 92 | 1315 |
| text | elementText | 31,046 | 157 | 336 | 453 |
| text | shouldSkipForTextMatching | 30,084 | 95 | 140 | 453 |
| aria | getTextAlternativeInternal | 24,032 | 302 | 1983 | 3881 |
| aria | innerSerialize and isTypedArray | 218,000 | 305 | about 485 | 3881 |
| aria | getElementComputedStyle | 130,000 | 196 | 307 | 3881 |
| fill | getElementLabels | 24,640 | 73 | 167 | 369 |
| trace | visitNode | 61,590 | 387 | 591 | 816 |

Ours: the `tagName` getter 147 ms of the role search (194,000 reads, 0.75 µs each), collection 3 to 5% (fill 10, trace 11,
textContent 15%), `popover` 38 ms of the trace. In the native profile 61 to 72% of the page's CPU is `es_jit.goose`.

## Findings, best first

1. **DOM getters leave the fast loop.** Measured, `trial-1-getters.patch`. `es_jit.goose`, `es_core.goose`.
2. **`tagName` and `nodeName` take nested calls.** Measured on top of 1, `trial-2-tagname.patch`: -11% on clicks by role,
   the other cases inside the noise. `2-dom.js`, `1-core.js`.
3. **Callbacks, closures, `map`, `find`, `split` leave the loop.** Profile only. Up to about a quarter of a role search,
   large work. `es_jit.goose`.
4. **Trace snapshots.** Profile only; the same exits as 3. No small fix.
5. **Serialising the aria answer.** Profile only, about an eighth.
6. **`getComputedStyle(e)` as a plain call in an isolated world.** 2.3 µs against 0.4. Playwright doesn't call it that way.
7. **fill and textContent.** No cause of their own.

## How sure

`same.mjs` compares aria trees, role and text counts and DOM names, also after nodes and prototypes change: both trials and
the base answer alike, and like Chromium. Eight tests pass on trial 1 (`compiled-*`, `computed-reads`, `attribute-names`).
The full suite was not run, and trial 2 only went through `same.mjs`. Not looked at: deep recursion through getters.

Not settled: what 3 would bring; why trial 2 makes `getByText` look slower (338 against 311).

## Run

```sh
F=tools/perf/findings/run3-playwright
node $F/run.mjs                                   # Goose and Chromium by turns
node $F/run.mjs --dirs out,out/other role text    # two builds
node $F/same.mjs out out/other                    # same answers?
node $F/calls.mjs                                 # single DOM reads, rough
node $F/heap.mjs out trace                        # memory
CASE=role-count node tools/perf/js/jsprof.mjs $F/blank.html --only-after --repeat 4 --drive $F/drive.mjs
CASE=role-count node tools/perf/native/profile.mjs $F/native.mjs --phase run --runs 2 --proc page --stack 16384
git apply $F/trial-1-getters.patch                # then trial-2-tagname.patch
```
