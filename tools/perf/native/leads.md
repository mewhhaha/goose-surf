# Leads from native profiles

Measured on a 4-CPU cloud machine at upstream 78bbfb1. "Chromium" is the
Playwright build in the same container. Times from `scale.mjs` are the best of two fresh
pages and are for sizes n, 2n, 4n. Nothing here is fixed.

Reproduce with `node tools/perf/native/scale.mjs CASE` and
`node tools/perf/native/profile.mjs --case CASE:SIZE --runs 1 --phase case`.
The source of each case is in `cases.mjs`.

## Confirmed: profile and source agree

1. **`Array.splice` copies the whole array twice.** `splice`, n = 5,000: 127,
   492, 1,976 ms. Chromium: 0.6, 1.5, 4.2 ms. `native_array_impl` pushes every
   element to the VM stack, sets the length to 0 and pushes them all back
   (`src/es_lib.goose:2814`). `el_set`, `el_get`, `push` and `el_push` have two
   thirds of the time.
2. **`Array.shift` moves every element one by one.** `shift`, n = 10,000: 33,
   124, 478 ms. Chromium: 1.9, 3.4, 61 ms. The loop is at
   `src/es_lib.goose:2678` and has 94% of the time. A queue drained with `shift()`
   is common in page code.
3. **`:has(+ …)` walks every following sibling.** `qsaHas`
   (`p:has(+ p b)`), n = 1,000: 12, 43, 156 ms. Chromium: 2.0, 2.9, 5.0 ms.
   `sel_has` (`src/ks_sel.goose:2410`) takes the parent as the root for `+` and
   visits all later siblings and their descendants. `+` needs only the next element.
4. **No class or id index for rules in quirks mode.** `quirksRules` (n rules
   `.aN .bN`, n elements), n = 500: 18, 46, 153 ms. The same page with a
   doctype: 6, 11, 19 ms. Chromium: 6, 10, 17 ms. `css_match_collect` skips the
   lookup when `es.doc_quirks` is set (`src/ks_css.goose:8731`), so every element
   tests every class rule.
5. **`Math.imul` costs about 25 ns in JIT code.** `imulBig`, 800,000 calls: 20 ms.
   Chromium: 3 ms. It goes through `jit_h_call`, where both arguments become
   doubles and pass `jit_to_uint32_slow` (`src/native/es_jit.c:10215`). In
   `pages/slow-js.html` the call and its helpers have over 40% of the time. Hash and random number
   code use it a lot.

## Hot, cause not confirmed

6. **Rotated or scaled layers.** `pages/paint.html`, screenshot 220 ms.
   `ks_paint.project_rgba` has 20% of the CPU time. It works per pixel in
   floating point (`src/ks_paint.goose:6081`).
7. **Gradients.** Same page: `ks_draw.grad_at` and `mix_color` have about 15%.
   They look up the stops and mix two colors for each pixel. A color table per
   gradient may help. Not tried.
8. **`b ~ p` without a match walks all earlier siblings.** `qsaSib`, n = 1,000:
   4.6, 17, 63 ms. Chromium: 0.8, 1.1, 1.8 ms. Time is in `sel_complex` and
   `prev_el`.
9. **Array spread.** `spread` (`a = [...a, i]`), n = 1,000: 8, 26, 119 ms.
   Chromium: 2.8, 5.9, 14 ms. Quadratic by nature, but elements are copied one
   at a time with `el_get` and `el_set`, and `gc_sweep` has 14%.
10. **JIT compilation on short pages.** `jit_compile_template` has 8 to 13% of the
    page's CPU time in the `cards`, `masks`, `children` and `effects` workloads of
    `bench-browser.mjs` with `RUNS=2`. `ab_grow` and `e8`, which write one byte at
    a time, are high in the self times. Longer sessions will show less.
11. **Layout after each change.** `thrash` (append, then read `offsetTop`), n = 200:
    23, 79, 282 ms. Chromium: 10, 26, 82 ms. Both are quadratic. Cost here is
    spread over `break_lines`, `place_in`, `s_kw` and `layout_flags`, which points
    at work on parts of the page that did not change. `styleRead` is faster than in Chromium.
12. **Generators.** `generator`, 200,000 values: 56 ms. Chromium: 6 ms. The body
    is interpreted in `run_loop`.
13. **Bounds checks.** With `--inlines`, `g_element_at_ptr` has about 10% of the
    self time in `pages/layout.html` and `pages/typing.mjs`. Samples can land on
    a neighbouring instruction, so this is an estimate.
14. **BigInt products.** `bigint`, n = 5,000: 3, 12, 52 ms. Chromium: 0.2, 1.0,
    2.8 ms (3.8 in a second round). At n = 20,000 `es_bigint.big_store` and `big_load`,
    which copy numbers in and out of the heap, have 60% of the self time.

## Looked at, seems fine

String building, property maps, `JSON`, regular expressions, `sort` on numbers,
tables, grids, floats, long texts and `innerHTML` all grow in step with their size.
