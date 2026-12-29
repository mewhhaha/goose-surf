# Leads and the README's benchmarks, measured quietly

Goose Surf 1e64e64 against Chromium 159 (headless shell) on the same 4 CPUs, median of 12, one-minute load
0.3 to 1.1, in ms. "Before" is b36ea2a0 of December 26, the last version with C code and machine code, median of 9.

| Task | README | Quiet | Chromium, quiet | Before |
| --- | ---: | ---: | ---: | ---: |
| script | 128.9 | 24.1 | 66.9 | 22.7 |
| static | 101.9 | 25.4 | 65.8 | 19.6 |
| resize | 153.8 | 26.6 | 82.7 | 20.5 |
| dom | 43.8 | 11.9 | 13.3 | 10.8 |
| app | 63.6 | 11.3 | **10.6** | 11.5 |
| compute | 40.5 | 8.6 | 10.4 | 10.6 |
| collation | 43.8 | 11.4 | 12.6 | 11.1 |
| array | 26.5 | 5.0 | 26.6 | 8.0 |
| collections | 37.7 | 4.4 | 28.5 | 3.7 |
| typedArrays | 28.6 | 5.0 | 7.5 | 6.6 |
| typedInputs | 31.4 | 5.4 | 6.6 | 6.4 |
| wasmValidation | 16.3 | 2.5 | 8.6 | 4.2 |
| wasmDecode | 51.7 | 7.5 | 8.7 | 8.7 |
| paint | 55.3 | 12.7 | 49.5 | 8.2 |
| mixed | 60.9 | 11.9 | 49.9 | 8.6 |
| layers | 42.5 | 9.9 | 66.6 | 6.2 |
| effects | 51.1 | 13.8 | 83.5 | 9.1 |
| cards | 29.9 | 14.8 | 49.9 | 10.8 |
| sparse | 10.7 | 8.0 | 51.1 | 5.3 |
| separated | 10.0 | 7.4 | 50.0 | 3.9 |
| masks | 12.5 | 9.7 | 66.8 | 5.1 |
| children | 12.8 | 9.0 | 66.6 | 4.9 |
| backdrop | 13.5 | 9.6 | 67.8 | 5.6 |
| canvas | 3.5 | 4.6 | 33.3 | 3.4 |
| start to first PNG | 466.2 | 74.1 | 162.9 | 60.8 |

Goose Surf is fastest on 23 of the 24 tasks and at the start; on `app` it is 0.7 ms behind, which is within the noise. Kitesurf was not run.
The differences only show at larger sizes, which is what sizes.mjs and the findings measure.

## Leads that did not hold up

- The tasks the README table shows as lost: almost certainly load, not the engine. Goose Surf ran at a load of 43.8 on a Ryzen 3800X, the
  stored Chromium numbers come from a 7800X3D at 13.4. With 11 busy loops on these 4 CPUs both browsers get about three times slower
  (dom 43 against 32 ms, app 33 against 27, compute 37 against 43, script 88 against 108). tools/update-benchmarks.py
  could refuse to compare runs whose machine or load differ, and print the CPU time it already has.
- Most of the time of the small tasks is the page load and two calls of the client (6 to 8 ms), the same in both browsers.
- `collation`: level with Chromium when quiet. A fix for it is under way elsewhere.
- `motion`: 16.8 ms between callbacks against 16.7. `stream`: 60 distinct images a second, 95% of the gaps below 18.8 ms (README: 38 and 53.3); Chromium's run did not finish within the 50 s it was given.

## Real, but not worth a finding here

- Captures of moving layers take 3 to 5 ms longer than before. About 2 ms is ks-serve (screenshot-host-bytes). Much of the rest is drawing turned layers
  (project_rgba, src/ks_paint.goose:6168, a quarter of the browser's CPU time in `cards`), probably because the compiler makes no vector code. Reading its
  settings into local variables first gained nothing. Still 3 times faster than Chromium.
- `updates` in tasks.html: one row of 8,000 changes height, 2.8 ms against 2.0. The whole page is laid out again: css/small-change-full-layout.
- Unpacking LZ4 eight bytes at a time: about 1 ms of a start.
- Opening the endpoint takes 13.5 ms, 6.1 before: ks-serve starts its own JavaScript controller. A third of it is the system
  handing out memory.
