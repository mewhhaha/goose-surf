# Leads from the rendering profile

Round 1, nothing fixed. Times are engine CPU in ms at 1280x800, medians of a few
samples on one machine. "Confirmed" means that a pair of pages differing in only
that point shows it. Causes read from the code but not tested say so.
Run each repro with `node tools/perf/render/render.mjs FILE --js "..."`.

`ROWS` below means 600 rows made by script:

```html
<!doctype html><style>body{margin:0;font:14px Arial}.hot{background:#fe9}</style><main></main><script>
document.querySelector('main').innerHTML = Array.from({length: 600}, (_, i) =>
  `<div id=r${i}>row ${i} the quick brown fox jumps over the lazy dog</div>`).join('')</script>
```

## 1. A long image URL is parsed again on every use (confirmed cost)

Setting or reading `img.src` costs about 25 to 45 ms per MB of data URL, each time.

| URL length | set `src` | set it on a second image | read `src` |
| --- | --- | --- | --- |
| 201 KB | 6.9 | 6.2 | 5.1 |
| 402 KB | 12.9 | 12.8 | 11.7 |
| 1608 KB | 51.9 | 49.6 | 43.1 |

On a 1 MB URL, `new URL(u)` alone takes 22.5 ms and `getAttribute('src')` 0.0 ms.
So the time is in URL parsing (`src/web/4-a-url.js`).

```html
<script>const u = 'data:image/png;base64,' + 'QUJD'.repeat(262144), im = new Image;
im.setAttribute('src', u); const t = performance.now(); im.src.length; document.title = performance.now() - t</script>
```

The whole load costs more than these calls. With a 640x480 picture (about 1 MB
as a URL), 20 images took 4300 ms to load and 1 image 480 ms, so about 200 ms
per image. The page without images took 78 ms. Decoding is about 28 ms of the 200. The rest is
`script and DOM`; which later steps parse the URL again is **unconfirmed**.

## 2. The `background` shorthand forces a full layout (confirmed)

Changing only a colour skips layout with `background-color`, not with `background`.

| Page, one class toggled | `background:#fe9` | `background-color:#fe9` |
| --- | --- | --- |
| `ROWS` | 4.1, 1203 boxes rebuilt | 1.4, no layout |
| `pages/list.html` | 16.1, 4204 boxes rebuilt | 5.4, no layout |

Repro: `ROWS` with `--js "document.getElementById('r3').classList.toggle('hot')"`,
then change the rule to `background-color`. `el.style.background = ...` does the
same. Likely place: a longhand that the shorthand sets is missing from
`is_paint_only_prop` (`src/ks_css.goose:6227`). Which one is **unconfirmed**.

## 3. Angled gradients are slow and repainted for every frame (confirmed)

`<!doctype html><style>html{height:100%}body{margin:0;background:linear-gradient(135deg,#204060,#a06080)}</style>`

| Angle | first screenshot | second, nothing changed |
| --- | --- | --- |
| 0deg | 3.3 | 1.9 |
| 90deg | 20.4 | 19.0 |
| 135deg | 66.0 | 64.6 |

The time is in `draw_tiles`. A page with a background image also gets no partial
repaint: `capture_regions` returns early for it (`src/ks_paint.goose:7674`, read
from the code). In `pages/pictures.html`, moving 1 card of 20 costs 108 ms, as
much as the first screenshot.

## 4. One grid or flex box turns off the text shortcut (confirmed for grid)

`ROWS` with `--js "document.getElementById('r3').firstChild.data='edit '+i"`:
1.4 ms, 0 boxes rebuilt. Add `<div style="display:grid"><i>g</i></div>` before
`<main>`: 4.0 ms, all 1206 boxes rebuilt. In `pages/tables.html`, editing one
cell costs 11.8 ms against 14.4 for the first render.

`flow_plain` (`src/ks_layout.goose:327`) checks every box of the page and refuses
any display but block, inline and inline-block. From the code, flex, tables and
positioned boxes do the same; those are **unconfirmed** separately.

## 5. Unchanged screenshots are encoded again on some pages

Simple pages reuse the last picture (0.4 to 1.5 ms, 0 pixels encoded). These did
not, though nothing had changed: list 4.6, tables 4.9, list with `--full` 139.

- One limit is the size: PNG data is only kept up to 512 KB
  (`src/ks_paint.goose:10603`). Noise on a canvas was reused at 354 KB and not at
  554 KB (7.1 ms), which fits.
- The list misses at 316 KB, so something else applies there: **unconfirmed**.
  Removing the `<a>` from each row brings reuse back. Row count is not the
  cause; 250 rows miss as well.

## 6. Changing opacity repaints the whole screen (seen once)

`ROWS` with `--js "document.getElementById('r3').style.opacity=.5+i/10"`: no
layout, but 1,024,000 pixels and 6.2 ms. A colour change on the same row encodes
30,720 pixels in 1.4 ms. Cause **unconfirmed**.

## 7. The same image is decoded once per `<img>` (confirmed)

20 images with one identical data URL give 20 decodes: 133 ms at 320x240, 569 ms
at 640x480. Repro: `pages/pictures.html`, line `images decoded`. Whether an http
URL shares its picture was not tested.

## Smaller

- `innerHTML` with a data URL of about 1 MB: 6 ms of `html parse` per call
  (119 ms for 20).
- Selector matching on `pages/list.html`: 53,578 steps and about 1.7 ms for 2,408
  elements and few rules.
- The first `pages/tables.html` screenshot varies from 13 to 24 ms in both
  builds. Cause **unconfirmed**.

- Seen while the profiler was extended, causes **unconfirmed**: a second PDF of an
  unchanged page costs as much as the first (`pages/print.html`, 49 of 54 ms); in it
  one picture used 12 times is packed again for each use (`pdf images`, 8 ms).
- A JPEG screencast picture of 1280x800 takes 37 to 45 ms to encode, so
  `pages/animation.html` drops from 60 to about 20 frames a second.
- An unchanged screenshot lays a same-process frame out again, but not one in its own
  process (`pages/frames.html`, `same shot`, `--frames`).

## Checked and dropped

- "Canvas pixel loops are slow." They are not: 307,200 steps take 10 to 20 ms.
  The time belonged to lead 1.
- "More than 4096 display items stop reuse" and "more than 256 layers stop
  reuse." Pages built to cross these limits still reused the picture.
