# What came to main last, and OPEN.md rows 13, 19 and 23

Main at 5512306, the ordinary browser build, alone on a machine with 4 cores. Medians of 5 runs in ms, unless a line says
otherwise; under 7% is noise. "Trial" is a build with all of [trial.patch](trial.patch) together. The details are in
[findings.json](findings.json), what turned out fine or brought nothing in [dropped.md](dropped.md).

| # | Finding | Case | Now | Trial | Chromium | Size | Files |
|---|---|---|---|---|---|---|---|
| 1 | `timeline-names` | 1,000 names asked for | 2,204 | 13 | 0.6 | 20 lines | `5-performance.js` |
| | | 8,000 measures from the first mark | 3,130 | 152 | 30 | | |
| 2 | `grid-named-lines` | 200 named areas | 406 | 7 | 2.1 | 10 lines | `ks_grid.goose` |
| 3 | `font-unicode-range` | Chinese font, 5 characters | 315 | 158 | 50 | 50 lines | `5-fonts.js`, `ks_web.goose` |
| 4 | `font-extra-files` | files loaded for "Hello world 123" | 5 | 1 | 1 | few lines | `ks_shape.goose`, `ks_css.goose` |
| 5 | `video-paused-seek` | 20 pictures from a film | 986 | 290 | 477 | 2 lines | `3-n-media.js`, `ks_web.goose` |
| 6 | `grid-max-content-rows` | wrong height of a row, px | 20 | 40 | 40 | 1 line | `ks_grid.goose` |
| 7 | `webaudio-samples` | 8 oscillators, 2 s | 1,471 | 204 | 10 | 110 lines | `4-webaudio.js`, `ks_web.goose` |
| 8 | `large-text-bodies` | a 4 MB module in 5 frames | 286 | 250 | 156 | open | `ks_host_io.goose`, `ks_engine.goose` |
| 9 | `module-versions-memory` | 400 versions, MB | 90 | not tried | | small first step | `es_core.goose` |
| 10 | `webm-index` | open a film of 1,000 s | 229 | not tried | 14 | open | `3-m-video.js` |

2 and 6 share a file, as do 3, 5 and 7; none depends on another. 3 and 4 together: 684 to 507 ms for 100 characters.

## The rows of OPEN.md

- **13, Chinese font:** half of the time for a short text is reading `unicode-range`, then come files nobody needs (3 and
  4). What stays is unpacking the needed files, about 4 ms each.
- **19, module in frames:** the limit of 256 KB for sending a body by reference explains 13%. The rest is copying in the
  host. Not settled: why a 4 MB body is stored through `cache_body_u16` though the host has a way to keep the raw bytes.
- **23, Web Audio:** interpreted loops over samples (7).

## Missing or wrong, not about time

- **MP4 never plays** in this build, whether H.264, VP9 or AV1, nor VP9 in WebM: only VP8. `canPlayType` says so
  honestly. README.md:179 still speaks of installing OpenH264.
- **Web Audio lacks** DynamicsCompressor, Analyser, WaveShaper, StereoPanner, IIRFilter, ScriptProcessor and AudioWorklet
  nodes. `createDynamicsCompressor()` throws, which well-known fingerprint scripts call.
- Square and sawtooth oscillators are not band limited: the sum over 1 s is 44,100 (Chromium 37,021) and 22,050 (18,518).
  The convolver is 0.7% quieter than Chromium's.

## Run it

```sh
npm ci --prefix examples && bash build.sh --browser
node tools/perf/findings/run3-new/cases.mjs                       # everything; needs ffmpeg for the films
node tools/perf/findings/run3-new/cases.mjs grid-areas --runs 5   # one case
node tools/perf/findings/run3-new/grids.mjs --show 2              # placed grids against Chromium
```

`PACKAGES` names a `node_modules` with `@fontsource-variable/noto-sans-sc` for `font-subsets`, `KS_OUT` another build's
`out` folder. To see the trial: copy the repository, `git apply` the patch there and build.

**The patch is proof, not a pull request.** Its natives (2340 to 2345) check neither types nor lengths, old code is left
behind early returns, and its 12 MB limit for kept bodies has no total. The web platform tests were not run with it.
Checked: 400 random lane layouts and all rendered sound (12 oscillator settings, a convolver) are the same as before.
