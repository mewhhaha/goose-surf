# Leads that did not hold up, and things that are fine

- Compiler gives up on hot functions of editors (outer variable slot over 255 at `src/es_jit.goose:478`, unsupported opcodes at `:438`): true for 400 to 470 functions, but allowing both gained nothing in real editors (CodeMirror 30 keys 2373 to 2240–2409 ms, its parser 276 to 268–292 ms; CKEditor, Slate, xterm.js the same). Only a tight made-up loop with destructuring went from 39 to 19 ms.
- CodeMirror, 30 keys in 300 lines 2531 against 169 ms: mostly its JavaScript parser (10 KB in 276 against 5 ms), plain script speed spread over many functions. It parses until its time budget is used up, so savings elsewhere hide in the total.
- xterm.js, 5000 lines of output 2804 against 98 ms, select all 462 against 24: script spread out, no single cause. First-look runs.
- Handsontable with 1000 rows loads in 3.5 against 0.37 s: its own script, spread out. Clicking, editing and the wheel are fine. First-look runs.
- Tom Select, flatpickr, Tagify: 1.2 to 4.6 times Chromium, no single cause.
- Monaco after the fix of `class-static-order`: 30 keys about 2.7 s in one run. Three layouts a key and a full restyle through `:has(:hover)`; belongs to `typing-relayout-editors` and `has-full-restyle`.
- `selection.modify` outside editors: 50 word moves 150, 300, 632 ms with 400, 800, 1600 paragraphs. True, but rare; already in `forms/dropped.md`.
- `getSelection().toString()` 63 against 0.8 ms and a TreeWalker over all text 30 against 1 ms with 1600 paragraphs: linear and small.
- Textarea with 1000 lines: typing, Japanese composition, undo, paste and fill are 1 to 3 times Chromium.
- Contenteditable with `white-space: pre-wrap` and one text: replacing all and pasting take 15 to 30 ms at any size. Only documents with many blocks are slow.
- Japanese composition in a contenteditable 262 against 53 ms: the layout per key, see `typing-relayout-editors`.
- Text of the world, 400 paragraphs each: Arabic, Hindi, Thai, Japanese, Korean, emoji, mixed directions, vertical text, many fonts, `text-wrap: balance`, line clamp, letter spacing, ligatures and justified text are linear and as fast as Chromium or close.
- Hebrew 34 against 8.5 ms, Chinese 28 against 9, `break-all` 21.5 against 7, long base64 with `overflow-wrap: anywhere` 67 against 26, an emoji line 52 against 12: slower, but linear and small. Lines without spaces are linear up to 40,000 characters.
- Selecting by dragging the mouse, Ctrl+C and Ctrl+End: as fast as Chromium or within a few ms per key.
- Not looked at: spelling marks, find in page of the browser itself, memory, `pressSequentially` on its own, a change for `focusgroup`.
- Dates, prices and collation: left out, being fixed elsewhere.
