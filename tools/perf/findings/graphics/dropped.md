# Leads that did not hold up

- **Rotated or scaled layers (native lead 6):** true but small. A 1100 px box turned by 3 degrees costs 33 ms (300/600/1100 px: 5/13/33), linear, about 40 ns per pixel in `project_rgba` (`src/ks_paint.goose:6081`).
- **All canvas colours are parsed on each write (js lead 3):** only partly true now. Hex, `rgb(1,2,3)` and `hsl()` with commas take 3 us or less. What is left is in `canvas-colours`.
- **The copy made when a canvas is drawn onto itself (scaling lead 12):** 3.4 of about 63 ms per 1200x700 draw. The per-pixel path is the cost, see `canvas-draw-image`.
- **A JPEG is decoded once for each `<img>`:** no, once for each URL. A page with 8 copies loads as fast as one with a single copy.
- **Huffman codes in PNG are read bit by bit (`src/ks_inflate.goose:35`):** true, but a table saved only 14 to 16% on noisy pictures (2000 px: 525 to 451 ms).
- **World map and icon pages repaint slowly:** no, faster than Chromium. The load of a detailed map (about 2060 ms, Chromium 407) is JavaScript that projects points.
- **getBBox after each SVG label:** about twice the time of Chromium (22 and 13 ms for 100 labels among 2000 shapes). With a `foreignObject` in the page, `svg_layout_foreign` (`src/ks_svg.goose:2541`) walks all drawings on each layout: 200 of 1736 ms of CPU time in one chart page, not looked into further.
- **Loops over ImageData:** 76 ms for 840,000 pixels, Chromium 9. A plain `Uint8Array` is as slow, so this is about JavaScript, not canvas.
- **getImageData:** the whole canvas takes 5.3 ms and single pixels are cheap.
- **toDataURL:** WebP is faster than Chromium and PNG close (25 and 17 ms). JPEG is slower (about 60 and 9 ms), but rare.
- **CSS blur, box-shadow and backdrop-filter:** no problem found.
- **Long lines on a canvas:** a line with 20,000 points is fine.
- **Loads of chart libraries:** ECharts takes 662 to 712 ms (Chromium 275) and Plotly 1383 (704). The time is spread over JavaScript, with no single cause in painting.

## Seen but not worked out

- Scaled `drawImage` (1000 sprites: 163 ms, Chromium 8.6), pattern fills (79 and 1.9) and `multiply` on a canvas (50 rectangles: 108 and 3.9) go through the same per-pixel loop as `canvas-draw-image`, but its fix would not cover them.
- Web fonts were used only as part of other pages; loading and decoding them was not measured on its own.
- Masks and blend modes on HTML elements were not measured on their own. Those on SVG shapes share the layer of `svg-layers`.

## On the new version (6a32e8e)

- All twelve findings are still there, and none was only in the JIT. The same throwaway changes were applied and help there too. In `findings.json`, `goose_now`, `cause_now` and `best_now` are for this version.
- **Pixel loops take 1.6 to 3.8 times as long, though their source is the same.** Native code is no longer compiled from C with clang for x86-64-v3, but from WebAssembly by `wtime-aot`. That is a guess from the build scripts, not tested apart, and no finding of its own. It makes the painting fixes worth more.
- **GPU work:** `src/native/graphics.c` drew WebGL and nothing else. It has no successor: `ks_graphics` (`src/ks_sandbox.goose:19`) always returns -1, so there is no renderer for WebGL. Canvas 2D and page painting never used it.
