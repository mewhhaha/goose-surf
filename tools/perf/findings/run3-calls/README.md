# Where libraries that compute lose time

Row 5 of [OPEN.md](../OPEN.md), at commit 352611c. Machine code and a new design of the interpreter are left out.
The findings are in `findings.json`, the largest gain for the smallest change first. What brought nothing is in `dropped.md`.

## In short

Nearly everything already runs as register code (75 to 99%), and collection is 1 to 6%. The time goes in two places: long
walks through the properties of an object, and operations that leave the fast loop (`jit_run_call`). Leaving and coming back costs about 0.1 µs
each time, and the libraries do it 80,000 to 1.7 million times a run.

All trials together, median (lower quartile) in ms. The factor is by the quartile:

| Library | Today | With all trials | | Chromium |
|---|---|---|---|---|
| js-yaml | 156 (145) | 122 (103) | 1.41x | 4.7 |
| fuse | 569 (525) | 400 (374) | 1.41x | 20 |
| immutable | 138 (130) | 126 (99) | 1.32x | 5.3 |
| acorn | 470 (397) | 338 (306) | 1.30x | 16 |
| minisearch | 415 (365) | 322 (287) | 1.27x | 31 |
| markdown-it | 192 (182) | 197 (166) | 1.10x | 10 |
| dayjs | 201 (180) | 177 (167) | 1.08x | 11 |
| lunr, d3-tree, lodash, postcss, papaparse | | | 0.96 to 1.02x | |

The machine was noisy: the same comparison gave acorn 1.62 and 1.30, immutable 1.18, 1.14 and 1.32, dayjs 1.19, 1.12 and 1.08. Take anything under 1.1 as nothing.
The build also had the trial for absent keys from `dropped.md`.

## Run it

```sh
npm ci --prefix examples        # playwright-core; build.sh first
node tools/perf/findings/run3-calls/libs.mjs acorn fuse --chromium     # whole libraries
node tools/perf/findings/run3-calls/ops.mjs --chromium                 # single operations, in ns
node tools/perf/findings/run3-calls/edges.mjs                          # results the changes could get wrong
```

`--out DIR,DIR2` compares builds. `trials/*.diff` are the changes that were tried. Each applies to 352611c by itself
(`git apply`). They are trials, not finished code.

## Are the results still right?

With all trials together: the libraries gave the same results; `test/compiled-*.mjs`, `bigints`, `building-ways`,
`class-static-order` and `many-properties` passed; `edges.mjs` printed the same as the ordinary build. test262 and the rest of the tests were **not** run.

`edges.mjs` differs from Node in four cases in the ordinary build too, so these are not from the trials:

- **Leaving `for...of` early ends the iterator** of an array, a text, a Map or a Set, and so does `const [a] = iterator`.
  `const i = [1,2,3].values(); for (const k of i) break; [...i]` gives `[]`, not `[2, 3]`. These iterators have no `return`, so they must go on.
- `text[7]` ignores a `7` on `String.prototype`.
- `Math.exp(1)` is 2.7182818284590455, not 2.718281828459045.
- The names of `Object.prototype` come in another order.

## Not settled

- `jit_run_mem` and `jit_run_num`, which run loops without calls, lack the changes for arrays and bits. The single operations did not get faster there.
- What a cheaper way back into the loop would bring (`price-of-leaving`): not tried.
- papaparse, postcss, lunr and lodash gain nothing here. In papaparse 17.5% is regular expressions. postcss leaves the loop 530,000 times, mostly for calls (`slice`), `push` and joined texts.
