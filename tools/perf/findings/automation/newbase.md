# Old version, new version, Chromium

Old: with C and the JIT. New: bfw/perf-base2 (6a32e8e), without. Medians, one run at a time.

## Vitest browser mode, whole run in seconds

| Suite | Old | New | Chromium |
|---|---|---|---|
| React, 20 files, 60 tests | 12.4 | 10.5 | 6.7 |
| Testing Library, 10 files of 10 | 11.2-12.3 | 10.9 | 6.8 |
| React tables (`rows`) | 10.2 | 10.7 and 14.0 | 3.1-4.1 |
| 40 very small files | 4.2 | 4.9 | 4.0 |

`rows` varies between runs, so both medians of five are given.

## Playwright, ms (table of 200 rows)

| Step | Old | New | Chromium |
|---|---|---|---|
| goto + 10 clicks, traced | 2500 | 9336 | 813 |
| goto + 10 clicks, not traced | 779 | 709 | 585 |
| 20 getByRole().click() | 2994 | 5294 | 1001 |
| 20 getByTestId().click() | 1349 | 1417 | 1001 |
| 20 getByText count | 508 | 1437 | 128 |
| ariaSnapshot | 557 | 979 | 96 |
| 20 fill | 740 | 1367 | 413 |
| type 30 characters | 526 | 849 | 172 |
| open and close a dialog x10 | 2132 | 3854 | 1448 |
| 20 selectOption + check | 2057 | 2791 | 1284 |
| 20 hover | 1083 | 936 | 1000 |
| 500 evaluate at once | 208 | 286 | 228 |
| evaluate returns 5,000 objects | 282 | 638 | 238 |
| 50 fetches fulfilled by a route | 58 | 112 | 65 |
| 50 fetches continued by a route | 81 | 156 | 99 |
| 50 fetches, no route | 50 | 123 | 53 |
| launch, page, goto, close | 109 | 129 | 462 |
| context, goto, close | 31 | 49 | 185 |
| reload | 27 | 32 | 65 |
| screenshot | 12 | 21 | 76 |
| full page screenshot | 47 | 134 | 684 |

Slower now and not looked into: plain fetches, results of 5,000 objects, dialogs, and inserting
nodes in the page itself (`frame.mjs`: 14.5 → 39-52 ms, Chromium 2).
