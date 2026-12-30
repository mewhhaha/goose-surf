# Dropped leads: forms and real input

In `findings.json`, `goose_now` was measured on `bfw/perf-base2` (6a32e8e), and line numbers are of that version. `goose`, `chromium`, `growth`, `best` and the profiles are of 78bbfb1, with the JIT, and the throwaway changes were not repeated. The same is true of the numbers below, unless they say otherwise.

- `first-frame-late`, every Playwright click waited about 13 ms too long for an animation frame: gone on the new version. `scheduleFrame` (`src/web/5-window.js:340`) now keeps to the beat of earlier frames. Ten clicks take 368 ms, from 525 (Chromium 355).
- Scaling lead 13, cursor moves by word: true but rare. `getSelection().modify()` outside an editable element builds the text of the whole document for each move (`textRun`, `src/web/3-html.js:1298`): 20 moves by word take 529 ms with 2,000 rows, Chromium 2 ms. Inside an editor and with real keys it stays at 2 to 6 ms, since only the editor is read.
- Text edits lay out the whole page as soon as it holds one input, button, image, flex box, list or positioned element: 20 edits take 187 ms with 4,000 rows, 32 ms on a page of plain blocks, Chromium 25 ms. True and common (`flow_plain`, `src/ks_layout.goose:327`), but it is lead 4 of the rendering profile and not special to forms. It is what is left of the cost of a key in a `contenteditable` element.
- `forms/fieldset disabled` and `form reset`: not slow at real sizes. Disabling 400 fields takes 9 ms (Chromium 9), a reset 8 ms (Chromium 2).
- `FormData` of a large form: 23 ms for 400 fields, Chromium 2 ms. Not traced.
- Long text areas: fine. With 2,000 lines, typing, paste, undo and scrolling cost about as much as in Chromium or less.
- Selects with 2,000 options: `selectOption` 58 ms each, Chromium 33 ms. Self time is spread out; about 40% of it is the full restyle and layout of `value-and-state-touch-document`.
- Hover, drag and wheel through CDP: faster than Chromium on most pages. SortableJS dragging, 180 ms for 10 steps against 68 ms, was not traced.
- Numbers for editors, React, selects and SortableJS are from a first look, median of three with two runs at once, so take them as rough.
- Quill, Lexical and ProseMirror: 6 to 16 ms a key with 300 paragraphs, Chromium 3 to 4 ms. The largest part is layout of the whole document. CodeMirror 6 did not start ("Invalid locale or unsupported Intl operation"), so its times mean nothing. That is a bug, not a slow spot.
- React with 200 controlled fields: 26 ms a key, Chromium 9 ms. Spread over event dispatch, React and layout; no single cause.
