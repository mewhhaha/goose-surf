# Leads that did not make the list

Measured on generated pages: article, documentation, 2000-row table, blog with 24 pictures, code with
highlighting, plain `pre`, a long specification, wiki, Markdown, KaTeX and mixed scripts.
Numbers marked "one run" come from a first survey with other work on the machine.

All numbers here are from the old version (with C code and JIT) unless marked "new version".

## Did not hold

- Unchanged screenshots encoded again (render 5): true for PNG files over 512 KB (`src/ks_paint.goose:10603`), but cheap. A repeat over raw CDP takes 7 ms (article), 11 (docs), 22 (table), 4 (code), 61 (blog, 1.4 MB). Chromium needs 68 for the article. In the blog drawing costs more than encoding.
- One picture decoded per `<img>` (render 7), for http URLs: they share one decode when asked for together. It holds for data URLs, see `data-same`.
- A second PDF costs as much as the first: true (1141 and 1041 ms for the article) because nothing is kept, but few print twice. What makes one PDF slow comes first.
- Slow first or full-page screenshots: as fast as Chromium or faster on nearly every page. Mixed scripts took 218 against 179 ms (one run).
- Reading text: `textContent`, `innerText` and `page.content()` are as fast as Chromium or faster (one run).
- Accessibility tree over CDP: 1496 against 1416 ms for the table, 1109 against 1043 for the code page (one run). The slow part is the script behind `ariaSnapshot`, see `aria`.

## True, but smaller

- Photos drawn smaller than they are go through floats per pixel (`src/ks_paint.goose:5275`, `:5423`): 269 ms for a full page with eight, 291 to 179 with an integer path in an experiment. Chromium needs 951. Try `repro.mjs photo-draw`.
- `getByText` on the code page: 402 against 67 ms (one run). 40% is `elementText`; `document.head` is looked up again for each element (`src/web/3-html.js:287`).
- Table backgrounds: 31% of a full-page screenshot of the table is `draw_backgrounds` (`src/ks_draw.goose:1387`), 15% `shared_lines` (`src/ks_table.goose:1151`). Still faster than Chromium.

## Open

- Hover on the documentation page stays at 46 to 63 ms per move. Fixing `details` and `hover-shorthand` (for text-decoration) in an experiment changed little there, so there is a third cause. Not found.
- Fixed headers: `scroll` proves the cause for absolute elements only. `repro.mjs scroll-fixed` shows the other half.

## Limits, not speed

- `DOMSnapshot.captureSnapshot` is not implemented, so the DOM snapshot could not be timed.
- A full-page screenshot over 200 million pixels fails with "Unable to capture screenshot" (`src/ks_paint.goose:11307`). Chromium manages one of the two pages that hit this.

## New version (6a32e8e)

Every finding is still there and nothing moved here. Other steps, old to new, median of 3 in ms:
`getByText` 215 to 394 (code), 220 to 502 (table), 231 to 399 (specification); accessibility tree over
CDP 1167 to 2871 (code); full-page screenshot of the article 329 to 637; second screenshot of the blog
63 to 118 and of the table 113 to 177; hover on the documentation page 40 to 67. Not looked into.
