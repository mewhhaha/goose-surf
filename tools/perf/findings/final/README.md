# The finished stack

`bfw/p2-final` (1ead6b2) next to main 1bf24de, on which it stands, the old main (`bfw/p2-base`, 1e64e64) and Chromium for Testing 159.
One 4-core Linux machine, nothing else running, builds by turns. Times are ms and medians. The machine was restarted since
[batch-13](../batch-13/README.md) and is faster now, so compare only within a table.

**Against main:** no benchmark task is slower. Restyling small pages costs a little more, see part 3.

## 1. Benchmark tasks and startup

3 rounds of 12 runs. Memory is PSS of all processes in MiB, in the same order as the times.

| Task | old main | main | final | Chromium | Memory |
|---|---|---|---|---|---|
| app | 14.1 | 11.0 | 10.4 | 12.3 | 50 / 40 / 40 / 162 |
| array | 6.0 | 4.9 | 5.0 | 22.3 | 49 / 38 / 38 / 197 |
| backdrop | 10.9 | 7.0 | 7.2 | 66.9 | 70 / 56 / 56 / 195 |
| canvas | 4.3 | 3.3 | 3.2 | 33.3 | 61 / 47 / 47 / 182 |
| cards | 19.2 | 15.3 | 15.2 | 50.9 | 73 / 62 / 62 / 183 |
| children | 11.0 | 7.2 | 7.3 | 66.6 | 70 / 56 / 56 / 192 |
| collation | 14.7 | 9.7 | 9.6 | 15.1 | 50 / 41 / 41 / 162 |
| collections | 6.6 | 6.9 | 6.4 | 34.1 | 49 / 39 / 39 / 166 |
| compute | 10.5 | 7.8 | 8.2 | 11.9 | 49 / 39 / 39 / 164 |
| dom | 14.7 | 12.5 | 12.3 | 14.0 | 51 / 41 / 41 / 164 |
| effects | 14.5 | 10.7 | 11.4 | 85.9 | 71 / 57 / 57 / 200 |
| layers | 11.2 | 7.4 | 7.9 | 66.8 | 70 / 56 / 56 / 192 |
| masks | 10.6 | 7.4 | 7.5 | 66.7 | 70 / 56 / 56 / 192 |
| mixed | 14.7 | 11.7 | 11.8 | 49.8 | 69 / 57 / 57 / 179 |
| paint | 13.2 | 11.3 | 11.2 | 49.8 | 68 / 56 / 56 / 180 |
| resize | 31.9 | 23.9 | 23.9 | 83.5 | 55 / 45 / 45 / 208 |
| script | 31.9 | 23.5 | 22.9 | 67.7 | 54 / 44 / 44 / 182 |
| separated | 9.3 | 6.2 | 5.8 | 50.2 | 69 / 56 / 56 / 181 |
| sparse | 8.8 | 6.0 | 5.9 | 50.8 | 69 / 56 / 56 / 182 |
| startup | 80.7 | 82.4 | 82.4 | 175.7 | 52 / 43 / 43 / 188 |
| static | 31.8 | 23.0 | 24.0 | 67.7 | 55 / 45 / 45 / 183 |
| typedArrays | 6.2 | 4.7 | 4.4 | 8.3 | 49 / 38 / 38 / 164 |
| typedInputs | 7.2 | 5.4 | 5.0 | 7.6 | 50 / 39 / 39 / 162 |
| wasmDecode | 8.7 | 7.0 | 6.7 | 7.8 | 51 / 41 / 41 / 163 |
| wasmValidation | 3.0 | 3.0 | 3.1 | 8.0 | 52 / 41 / 41 / 168 |

Differences between main and final of up to 7% in either direction are within the scatter of the rounds.

One small page: old main 47.6, main 37.1, final 37.2 MiB. `bfw/p2-batch-13` takes 34.8 and 09c6af6 33.8, so main grew by about 2 to
3 MiB after them.

## 2. Script that was slower than on the old main

5 rounds, audio 3.

| Case | old main | main | final |
|---|---|---|---|
| 1 million function calls | 165 | 286 | 164 |
| typed array, bytes | 37 | 54 | 16 |
| typed array, floats | 30 | 37 | 11 |
| a string read by index | 68 | 65 | 26 |
| audio rendering | 1,370 | 1,743 | 1,237 |
| closures | 46 | 62 | 48 |

## 3. Layout and style, 90 of the 159 cases

4 rounds. Over 406 cells final takes 2% less time in the median. 23 cases are clearly faster, by up to a factor of 3; one row or cell
changed on a page with many other elements takes 5 to 8 instead of 8 to 10.

Slower than main, all small:

| Case | main | final |
|---|---|---|
| one class change, 100 rows, `:last-child` | 2.3 | 2.6 |
| the same with `.list .t`, `[title~="y"]`, `.item.odd` | 2.3 to 2.4 | 2.7 to 3.0 |
| restyle with `b:only-of-type`, 400 rows | 1.5 | 1.8 |
| restyle with `:is(.a,.t)`, 400 rows | 2.0 | 2.4 |
| build 200 inline-blocks | 0.8 | 1.1 |

With 200 rows `:last-child` is faster than main (3.0 to 2.3). Percent heights nested 32 deep: 1.9 and 2.0, no clear difference. The
cell of `:last-child` that was slower on batch-13, a page with many other elements, was not reached at the same size in this run.

## 4. From the ranking

2 rounds.

| What | main | final | Chromium |
|---|---|---|---|
| a chat appends a message and drops the oldest, 200 messages | 2.6 | 0.3 to 0.4 | 0.2 |
| the same, scrolled to the end | 3.0 | 0.7 | 0.2 |
| 20 `getByRole().click()` | 1,735 | 1,669 | 675 |
| 30 keys in CodeMirror | 1,280 | 1,294 | 149 |
| 30 keys in Slate | 725 | 705 | 140 |
| search index of 8,000 texts (minisearch) | 1,834 | 1,796 | 121 |
| first layout of 2,000 skipped sections | 217 | 200 | 29 |

Only the chat moved. The two rounds of the others scatter by up to 20%.
