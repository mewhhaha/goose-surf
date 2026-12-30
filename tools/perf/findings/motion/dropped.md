# Leads that did not hold up

Times are medians in the ordinary build, 1280x800 unless noted.

- WebP screenshots: 19 to 29 ms at quality 80; Chromium takes 69 to 89.
- PNG capture of moving pages in general: 5 to 14 ms for GSAP, scroll, dashboard and canvas pages; Chromium takes 31 to 50. The slow pages all have a cause in `findings.json`.
- Late frames: 60 `requestAnimationFrame` calls take 999 ms. Only timers are late.
- Late ends of transitions: `transitionend` after 304 ms for 300 ms; Chromium 312.
- `document.getAnimations()` with 400 animations: 2.0 ms; Chromium 1.7.
- The limit of 1,398,101 pixels for partial painting: lifted in an experiment, no clear gain for a dashboard at 1920x1080 or scale factor 2, and 125 instead of 140 ms for a large canvas.
- Giving up partial painting under a background image: lifted in an experiment, no gain while the angled gradient itself is this slow.
- Seeking 400 paused animations through `currentTime`: 4.7 ms against 1.2, linear (100: 1.2, 200: 2.2). Too small to rank.
- JPEG and WebP captures never paint only the changed part (`src/ks_paint.goose:11343`). True, but encoding takes most of the time; look again once the JPEG encoder is faster.
- Transparent screenshots paint twice, by the source. Not measured.
- The first transitions of a page start slowly (native lead 10): on the old version 30 elements took 17.4 ms, and 4.6 once compiled. The cause was the JIT warming up, and compiling 60 motion functions ahead gave 7.9. The new version has no JIT: 8.7 ms at first and 7.2 later, so the cold part is gone.

# The new version (6a32e8e)

`goose`, `best` and the experiments in `findings.json` are from the old version, `goose_now` and the line numbers from the new one. `KS_OUT=<build>/out` runs `repro.mjs` on another build.

Painting got slower because of the code generator, not the painting code, which is almost the same. The `cards` workload of `tools/bench-browser.mjs`, median capture in two runs of 5:

| Build | ms |
|---|---|
| Old source, clang (the default then) | 9.4, 9.6 |
| Old source, `KS_ENGINE_BACKEND=aot` | 16.2, 15.7 |
| New source, wtime-aot (the only one now) | 16.2, 17.0 |

The old source with AOT also takes 159 ms for the JPEG case, against 41 with clang and 142 on the new version. Which instructions are missing (vectors, inlining, bounds checks) was not looked into. Work that is left out therefore saves more now than before.
