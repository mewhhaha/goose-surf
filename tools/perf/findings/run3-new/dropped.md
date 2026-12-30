# Looked at and dropped

Three runs, ms, Goose / Chromium at the largest size, unless said otherwise.

**About as fast as Chromium, or linear and small**

- Placed grids: numbered lines 7.6 / 6.2, spans 9.0 / 9.4, a calendar 5.7 / 3.0, subgrid 11.4 / 9.2, absolutely placed
  items 17.4 / 10.0, five changes in 2,000 items 20 / 8.3. Automatic, dense, far-off rows and nested grids are fine too.
- Playing WebM at 360p and 720p: 59 of 60 pictures in 2 s, no timer later than 19 ms (Chromium 12).
- `measure()` 226 / 64 for the most entries and a PerformanceObserver 98 / 26: linear.
- Modules: one imported by many, a barrel, namespaces and `export *` over 80 modules (158 / 123).
- 2,000 small requests at once 1,690, 1,000: 825 / 494 (Chromium fails at 2,000). 400 in turn 696 / 552.

**Tried without gain**

- A calendar in minutes (`grid-minutes`: 1,440 `auto` rows, 400 items over 15 to 234 of them) takes 20.8 / 4.4 (5 runs).
  Half is in `track_spread`, which walks all rows five times for each different span. Leaving out the steps in which no
  row can grow brought nothing (18.1, 19.2 before; 18.4, 19.7 after). It is linear in the items.
- The 256 KB limit for bodies by reference does nothing for `fetch()` of 16 MiB (237, 250 before; 228, 213 after).
- The seek itself in a long film: 200 to 186 with the kept decoder, noise.

**Not a finding**

- `modules-hot-memory` did not grow with #458: 27, 49, 89 MB before, 26, 48, 90 now. One run can be 10 MB off, by
  when the collector last ran.
- `grid-row: auto / -2` without explicit rows gives another height than Chromium, which drops the empty row.

**Seen on the way**

- `drawImage` from 640x360 to 160x90 costs about 7 ms (`cv_paint`, src/ks_canvas.goose:210). It belongs to the canvas area.

**Not reached**

- Host input and output beyond large bodies and many small requests: WebSockets, uploads, downloads.
- Memory of decoders that are kept, the timeline in workers, and most of the random grids that still differ.
