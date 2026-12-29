# Rendering profile

Splits a page load, a page change and a capture (screenshot, screencast or PDF)
into stages, and counts the work: elements restyled, boxes built and laid out,
pixels painted and encoded, images decoded. It also splits the time by frame and
process, and measures pages that never stop moving.


> **On the pure Goose build** (December 2026): the clock is `stages.goose`, added to the copied system call module.
> While `render.mjs` runs, `ticker.c` keeps one CPU busy writing the time for it, so leave a CPU free.
> It needs a C compiler for that one file. Checked again on this version: the sum of the stages agrees with the
> kernel's CPU time within about 4%, and 0.2 ms planted in `break_lines` appeared as +41 ms of `line breaking`
> and nowhere else. The overhead table below is from the older version.
> `print.html` was run next to a build: its images make the sum noisy.

## Use

```sh
bash tools/perf/render/build.sh          # once, and after changes in src/ (~2 min)
node tools/perf/render/render.mjs PAGE --change FILE
node tools/perf/render/render.mjs PAGE --js "document.body.style.color = i % 2 ? 'red' : 'blue'"
```

It needs the README's normal build tools and `npm ci --prefix examples`.
`PAGE` is a file, an http(s) URL or a data URL. `i` is the number of the update, from 0.

| Option | Meaning |
| --- | --- |
| `--runs 7`, `--updates 6` | fresh pages; changes on each page |
| `--size 1280x800` | viewport |
| `--as png` | what a capture is: `png`, `jpeg`, `webp`, `pdf`, `cast` (JPEG screencast) or `cast-png` |
| `--quality N` | for JPEG and WebP; WebP without it, or with 100, is lossless |
| `--full`, `--clip SELECTOR` | capture the whole page, or one element |
| `--span 1000` | for a page that never goes quiet: measure this many ms, print the cost of one frame |
| `--frames` | stages of each frame (iframe), when the page has several |
| `--shaping` | time text shaping by itself; slows text down |
| `--functions` | time and calls per engine function |
| `--json` | everything, with every sample |
| `--png PREFIX` | save the first and last capture, to check the page is right |
| `--build out` | run the default build: CPU totals only, to measure overhead |

There is a sample page for each kind. They take 2 to 25 s each:

```sh
cd tools/perf/render
for p in list tables pictures; do node render.mjs pages/$p.html --change pages/$p.change.js; done
node render.mjs pages/print.html --as pdf --change pages/print.change.js
node render.mjs pages/capture.html --change pages/capture.change.js --as webp   # or jpeg, cast, --full, --clip '#card'
node render.mjs pages/frames.html --change pages/frames.change.js --frames
node render.mjs pages/animation.html --span 1000
node render.mjs pages/text.html --change pages/text.change.js --shaping
```

## What it shows

There are five phases: `load`, `shot` (first screenshot), `same shot` (a second
one, nothing changed), `change` (the script) and `change shot` (the screenshot
after it). Style and layout run when something asks for them, so the layout
after a change is usually in `change shot`, not in `change`.

With `--as pdf` the captures are called `pdf`, `same pdf` and `change pdf`; with a
screencast `cast start` (up to the first picture) and `cast next` (from the
acknowledgement to the next picture).

- Stage times are self times. A nested stage pauses the outer one, so they add
  up to the engine's busy time.
- The columns show the one sample with the median engine time, not a median per
  stage. The range over all samples is below it.
- "One change redoes" compares the update with the first render.

**PDF.** In the `pdf` columns, STYLE is the print styles and LAYOUT the layout for
paper. PRINT has the rest: `page rules` (`@page`, margin boxes), `page breaking`,
`pdf drawing`, `pdf text`, `pdf font outlines` (text in web fonts, drawn as
shapes), `pdf images` (packing) and `pdf file`. Shadows, gradients and pictures are
painted to pixels first, so they also show under PAINT.

**Frames.** With more than one frame, a table gives the time of each and of each
process, with the kernel's CPU count for the process. `render.mjs` serves the
folder on `127.0.0.1`; `http://localhost:PORT/` is another site, so a frame from there
gets its own process (see `pages/frames.html`). A capture turns every child frame
into a PNG, which its parent decodes: that is `image decode` in the parent.

**Endless pages.** `--span` measures the page twice: with nobody looking, then with
a screencast that acknowledges at once. Times are divided by the frames the page
showed, except in `load`. An animated page can look quiet between two frames, so
use `--span` for it even if the normal mode prints no note.

**Pixels.** `pixels repainted` is the area cleared and drawn again, `pixels encoded`
what went into the picture. Partial repaints make the first smaller.

## Do the stages add up?

`check: engine CPU by kernel` is a separate measurement, from
`/proc/<pid>/schedstat`. Default runs, in ms (sum of stages / kernel):

| Page | load | first capture | same again | change | capture after it |
| --- | --- | --- | --- | --- | --- |
| list (flex, text) | 13.5 / 13.7 | 21.5 / 21.6 | 5.43 / 5.48 | 0.70 / 0.76 | 17.8 / 17.9 |
| tables (table, grid) | 10.7 / 10.8 | 14.9 / 14.8 | 5.61 / 5.66 | 0.53 / 0.58 | 11.9 / 11.9 |
| pictures (images, effects) | 1047 / 1047 | 110 / 111 | 107 / 107 | 1.38 / 1.42 | 111 / 111 |
| print, `--as pdf` | 93.4 / 93.5 | 53.5 / 53.5 | 48.8 / 48.5 | 0.68 / 0.72 | 48.2 / 46.4 |
| capture, `--as jpeg --clip '#card'` | 78.4 / 78.7 | 10.3 / 10.3 | 8.97 / 9.03 | 0.95 / 0.99 | 9.59 / 9.67 |
| capture, `--as webp` | 78.2 / 78.4 | 23.5 / 23.5 | 18.4 / 18.4 | 0.96 / 0.99 | 18.5 / 18.3 |
| capture, `--as webp --quality 60` | 79.7 / 79.8 | 25.6 / 25.7 | 23.2 / 23.0 | 1.01 / 1.05 | 24.8 / 24.9 |
| capture, `--full` | 81.0 / 81.2 | 24.1 / 24.2 | 21.0 / 21.1 | 1.01 / 1.05 | 20.4 / 20.5 |
| capture, `--as cast` | 81.5 / 81.6 | 57.0 / 57.0 | | 1.06 / 1.10 | 54.8 / 54.6 |
| frames | 24.7 / 25.0 | 21.9 / 22.2 | 9.89 / 10.0 | 1.12 / 1.16 | 11.8 / 12.0 |
| animation, one frame | 30.5 / 30.6 | 3.57 / 3.60 (no capture) | 55.7 / 55.6 (screencast) | | |

Most agree within about 1.5%, or 0.06 ms in the very short `change` phase. A sample in
which the engine probably lost the CPU for a moment is further apart (up to 8% seen,
with the sum too high), like the last one of print: in the next run all 42 samples of that phase were within 0.3 ms. Each
process of the frames page agrees with the kernel in the same way. The `capture` and
animation rows were measured while another program ran.

**A planted slow stage.** `PLANT="FILE:FUNCTION=MICROSECONDS ..." bash build.sh`
makes functions slow in a separate build, `out/perf-render-planted/out`. The
functions below have no timer of their own, so this checks where their time goes:

| Planted | Expected | Seen |
| --- | --- | --- |
| `pdf_frame`, 0.5 ms for each of 15 pages | `pdf drawing` +7.5 | +7.8 |
| `pdf_font`, 0.1 ms, 12 calls | `pdf file` +1.2 | +1.2 |
| `page_repeat`, 0.02 ms a call | `page breaking` up | +0.8 |
| `cos_table`, 2 ms a JPEG | `jpeg/webp encode` +2 | +1.8 |
| `vtable`, 0.4 ms, 5 calls (lossless WebP) | `jpeg/webp encode` +2 | +3.5 (this stage varies by a few ms) |
| `vp_planes`, 3 ms (lossy WebP) | `jpeg/webp encode` +3 | +3.7 |
| `paint_overlay`, 1 ms a capture | `capture, other` +1 | +1.0 |
| `ligature`, 0.01 ms a call, `--shaping` | `text shaping` up | +60 |
| script loop in the frames, 20 and 40 ms | frame 1 +20, frame 2 +40 at load | +19, +42, other frame -0.5 |
| script loop, 3 ms for each animation frame | `script and DOM` +3 a frame | +2.7 without capture, +2.0 with screencast |

The client wall time is not the same number. It adds the host and the transport,
and stops at the reply, while the engine time includes cleanup after the reply.

## Overhead

Engine CPU, default build → instrumented build, median of 3 to 6 alternating rounds:

| Page | load | first capture | same again | capture after a change |
| --- | --- | --- | --- | --- |
| list | +3% | +4% | -3% | +3% |
| tables | +6% | +4% | +1% | +3% |
| print, `--as pdf` | -10% | +5% | +2% | -1% |
| text, `--shaping` | +11% | +26% | +27% | |
| animation, `--span 1000` | +13% | +4% (no capture) | +4% (screencast) | |

The rounds vary by up to 10% either way, so do not trust a difference under 10%
from one run. `pictures`, `frames` and `capture` were only measured while other
programs ran; there most phases were between -6% and +9%, but `same shot` of
`pictures` was +20% (4 samples).

The captures of both builds are the same files, byte for byte, for the list, print,
frames, text and capture pages.

The default build is unchanged: `build.sh` copies the sources to
`out/perf-render/` and adds the timers there (`stages.json`, `instrument.py`,
`stages.goose`, `ticker.c`). No file outside `tools/perf/render/` is edited. If a listed function
is renamed, the build stops and names it; update `stages.json`.

## What it cannot show

- **Script by function.** `script and DOM` is all engine time that no other stage
  claims. That includes the browser's own JS in `src/web`, such as URL parsing.
- **All text shaping.** `--shaping` times the choice of glyphs, ligatures and
  kerning, in layout and in painting. Joining Arabic letters is always timed. Plain
  ASCII text is measured and kerned in one loop, which stays in `text measuring`.
- **Paint and encode, always.** Screens drawn straight from flat runs appear as
  `paint+encode spans`, because one loop does both. JPEG, WebP and full-page
  captures never take this path. In the counts, these pixels are in both lines.
- **Pixels drawn twice.** `pixels repainted` counts an area once for each repaint,
  not once for each layer on it. Both pixel counts are for all frames together,
  but `pixels encoded` includes `canvas.toDataURL()`.
- **Style by element.** An element restyled twice counts twice.
- **Time off the CPU.** The clock runs on if the engine is preempted or blocked,
  so a busy machine inflates stages. The kernel check then disagrees.
- **Host work.** The host process has one total. Network waits are not split.
- **Script across frames.** When one document's script calls into another, the
  time goes to the document whose script started. Garbage collection, waiting and
  reading commands belong to no single frame. Only the first 63 documents of a
  process are kept apart.
- **Printing's aftermath.** A PDF leaves styles and layout to be done again for the
  screen. That cost is in whatever comes next, not in the `pdf` column.
- **PDF options.** Always with backgrounds and the page's own `@page` size. Paper
  size, scale, page ranges and streams cannot be chosen.
- **Screencast options.** One fast viewer; no size limits, slow viewers or skipped
  frames. A change that draws nothing new costs a wait of 2 s and several
  captures, and prints a note.
- **Not tested:** workers, WebGL, video, navigation inside a frame. Linux on x86-64
  only.
