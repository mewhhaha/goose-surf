# Leads that did not hold up, or that belong elsewhere

Ordinary build, next to Chromium. "Once" means one run, often beside other work.

- **Removed frames leave 100 KiB each.** No longer true. Pages with 5, 20 and 40 rounds of 50 frames held 35, 37 and 38 MiB, so about 2 KiB a frame (`big.mjs rounds`, once each).
- **`string-places`.** Strings stay level at 2.2 MiB over 14,000 form fills. The page went from 23 to 30 MiB and a fill from 3.0 to 4.3 ms, once and beside other work. Not confirmed, not explained.
- **The fixes of PR 416 and 427.** They hold in the test apps: 31.8 to 33.6 MiB over 4,000 views, report level at 260 to 262. React Router, Vue, CodeMirror, Chart.js, AG Grid and Quill from npm have no large leak; React Router's 2.8 KiB a view is `attribute-values-kept`.
- **AG Grid grows by 48 KiB an update.** It has an end: `style_all` in `src/ks_css.goose` starts again at a limit. 88 to 138 MiB in 350 updates.
- **An idle browser.** Cheaper than Chromium: 44 MiB and 0.6 ms of CPU a second against 345 MiB and 23 ms. 50 tabs: 140 against 1,131 MiB (`idle.mjs`).
- **Thousands of contexts.** Level at 63 to 68 MiB in the browser process after 1,800. A context goes from 26 to 29 ms.
- **50 tabs, then closed.** The memory comes back: 25 MiB in the browser process.
- **A page that is killed or runs out of memory.** The browser and the other page lived every time: signal, objects, text, arrays, buffers and canvases (`kill.mjs`). The client gets a crash event. The crashed page cannot load again and must be closed.
- **Endless recursion.** A RangeError, as it should be.
- **100,000 table rows.** First layout 1.9 s, Chromium 2.6 s, with half the memory. Changing one cell takes 1.63 s against 0.23 s (0.41 and 0.81 s with 25,000 and 50,000 rows); that is `apps-whole-page-layout`.
- **50 MB of JSON.** `response.text()` takes 3.2 s against 0.17 s. That is `network-bodies-as-json`.
- **100,000 lines in a `<pre>`.** Faster than Chromium.
- **Deeply nested elements.** In line with the depth up to 20,000 (784 ms). 200,000 took 14 s, once; no real page does this.
- **400 frames open at once.** 4.6 to 6.5 ms each and 163 MiB in all, once. Not looked into further.
- **Slow updates in Vue, Chart.js, AG Grid and CodeMirror.** 10 to 70 times slower than Chromium, mostly page functions that are interpreted. That belongs to the work on calls and the compiler.
- **Smaller object records.** Making two fields of `Obj` 32 bits wide should save 8 of 92 bytes. The change was not finished, so nothing was measured.
