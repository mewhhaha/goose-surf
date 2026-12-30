# Leads that did not make the list

Pages were made here with real libraries from npm and generated pictures, sounds and data.
Numbers marked "survey" are one run with other work on the machine: they show a size, no more.

## Did not hold

- A dashed border with `background-clip: border-area` painted wrong after a partial repaint: not reproduced. Dashed, dotted, double and solid borders with a gradient and with a plain colour were each compared after a small box moved over the top border, partial against full repaint. All were the same. Not tried: scrolling, corners, and border colours you can see.
- Pictures from SVG files cost twice the same drawing inside the page: true, but no cause of its own. It is the strips, see `svg-repaint`.
- The error of PDF.js makes it slow: no. See `static-order`; with the worker running the load was not shorter.
- Skipping the empty pixels of a canvas path: hardly faster. Only touching fewer pixels helps, see `canvas-paths`.

## Slow, but only because JavaScript is

No media function stands out in the profile; the time is spread over the interpreter.

- D3 maps (load 6622 ms against 411, survey), D3 force layout (3912, 188) and Cytoscape layout (3532, 276).
- Reading of options in Chart.js (1002, 169), ECharts (1179, 324; as SVG 2717, 352), and KaTeX (1182, 512).
- Building objects in Fabric (3496, 459). Its redraw is in `canvas-turned-image`.
- PDF.js (2991, 418) and Konva (redraw 255, 13): mostly canvas text, which bfw/p2-fix-canvas-drawing works on.

## Not there at all, so nothing to time

- AVIF; H.264 and VP9 video; MP3, AAC and Ogg sound (`decodeAudioData` gives EncodingError).
- WebGL for real use: three.js says "Error creating WebGL context", there is no `webgl2`, and a small WebGL 1 shader with sin and length does not link. `ks_graphics` answers -1. Pages with maps or 3D stay empty.

## Fine

- GIF, animated PNG and animated WebP; large JPEG (survey 220 ms against 48) and WebP (396, 41) have no loop that stands out beyond the way of their bytes, see `bytes-as-text`.
- VP8 video, and seeking in it (124 ms against 39, survey).
- CSS filters (blur, drop-shadow, colour changes).
- Icon fonts of normal size (129 ms against 137, survey). Only the full 4 MB font is slow.
- Mermaid (443, 251) and Leaflet with local tiles (458, 204), survey.
- A printed report with charts and tables (106 ms against 701, survey), printed Mermaid (297, 165) and SVG (250, 119).

## Not looked at

- PixiJS and MapLibre pages: both need WebGL.
- Memory of any case here.
- Colour profiles, 16-bit PNG, CMYK JPEG, and Lottie with masks or pictures.
