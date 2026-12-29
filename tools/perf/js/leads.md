# Leads

Slow things seen while building the profiler. Nothing here is fixed.

The repros are the cases of `fixtures/leads.js`. Times are ns per operation in
the **ordinary** build (`out/`), the range of three page loads, each the median
of 7 runs of 1000 (DOM) or 5000 (the rest) operations. Chromium is headless
159.0.8154.112 on the same machine. The clock steps are about 0.1 ms, so
numbers under 100 are rough. To see where the time goes:

```sh
node tools/perf/js/jsprof.mjs tools/perf/js/fixtures/leads.js --only-after --eval "lead('NAME', 5000)"
```

In any browser, load the file and call `leads()`, or `leads(true)` for the DOM
cases with a `MutationObserver` on the document's attributes.

## Confirmed

| | Case | Goose Surf | Chromium |
| --- | --- | ---: | ---: |
| 1 | `style.setProperty, one property` | 11500–12100 | 300 |
| 1 | `style.opacity =, one property` | 12300–12700 | 200 |
| 1 | `style.setProperty, same value` | 6100–6400 | 200–300 |
| 2 | `setAttribute("class"), .style was read` | 1800–1900 | 100–200 |
| 2 | `setAttribute("class"), new element` | 100 | 100 |
| 2 | `classList.toggle` | 7200–8000 | 100–200 |
| 3 | `fillStyle = hsl(), 2 colors` | 13400–13500 | 40–60 |
| 3 | `fillStyle = hsl(), always new` | 16700–17700 | 700–760 |
| 3 | `fillStyle = 2 hex colors` | 980–1180 | 40 |
| 4 | `new Derived (super())` | 800–820 | 0–20 |
| 4 | `new Implicit (no constructor)` | 700–740 | 20–40 |
| 4 | `new Base (no extends)` | 60–80 | 20 |
| 5 | `sort 5000, (a, b) => a.k - b.k` | 580–600 | 140 |
| 6 | `for-of over a generator` | 320–360 | 20–40 |
| 7 | `Date.now()` | 280 | 60 |
| 8 | `text.match(/\w+/g)`, per word | 120 | 20 |

1. **Every inline style write serializes the whole declaration.** The largest
   part is `lines` (`src/web/2-c-css-style.js:411`), 14 of 53 ms for 5000 writes
   with one property. Each call leaves compiled code six times: a for-of over a
   `Map` (`GET_ITER`, `ITER_STEP`), and `GET_ELEM`, `SET_ELEM`, `SET_PROP`
   and new string units. `invalidateLines` (line 166) also leaves on both of its writes
   (`map._lines = null`). Writing the value that is already there costs half
   as much as a change, since it is found out by comparing the text.
   With an observer on attributes a change costs 15600–17400.
   In `app.html`, `lines` is 57 of 376 ms, the most of any JavaScript function.
2. **`setAttribute` is never compiled.** It has a shortcut in the engine
   (`simple_attribute`, `src/ks_web.goose`). `jit_should_compile`
   (`src/native/es_jit.c`) leaves out all functions with a shortcut, also when
   the shortcut refuses. It refuses for elements with a symbol property, and
   reading `.style` or `.classList` makes one. The JavaScript body
   (`src/web/2-dom.js:1261`) is then interpreted on every call: 15 of 38 ms in
   `classList.toggle`. Shortcuts 0 to 18 are all left out this way. Whether
   others are refused often is **unconfirmed**.
3. **Canvas colors are parsed again on every write.** `parseCanvasColor`
   (`src/web/9-canvas.js:240`) keeps nothing, so two colors by turns cost nearly
   as much as always new ones. The time is in the CSS tokenizer: `one`, `at` and
   `read` in `src/web/2-a-css-values.js`. `one` leaves compiled code three times
   per color for `TO_NUM` at line 113. In `animation.html` this is 67 of 350 ms.
   Hex colors have a quicker path, `fastCanvasColor`, still about 1 µs.
4. **Constructors of derived classes are never compiled**, as `OP_SUPER_CALL`,
   `OP_DEFAULT_SUPER` and others are not in `op_is_supported`. Every `new` is
   also an exit (`NEW`) from the compiled caller. About ten times `new Base`.
   Custom elements and most component classes are such classes.
5. **`sort` with a comparator** makes 56071 comparisons for 5000 items, so
   about 50 ns each. The comparator runs in the VM's shortcut for tiny functions
   (`try_leaf` from `sort_compare` in `src/es_lib.goose`), not compiled.
6. **Generators are never compiled**, and each step of a for-of is an
   `ITER_STEP` exit. Async functions are not compiled either, but `awaits` in
   `compute.js` took about 0.2 µs per `await`, so they matter less.
7. **`Date.now()` is an exit** (`NATIVE_CALL`) each time, and so twice the price
   of `performance.now()`, which is JavaScript but compiled.
8. **`match` with /g** stays in one built-in (native 963), about 120 ns a word.

## Unconfirmed, seen in one or a few profiles

- `getBoundingClientRect` after a style write on each of 150 rows
  (`app.html`): 91 ms in `rect`, 0.6 ms each, for a list of 150 small items. Layout probably starts over each time. This is outside JavaScript.
- `new` run by *interpreted* code always interprets the constructor, even when
  it is compiled already (`enter_frame` in `src/es_vm.goose`). Found by reading
  and by the profiler's reasons (`3x`–`350x` in `app.html`), not timed.
- Garbage collection takes 39 ms of 286 in `animation.html`, in 11 goes, and
  compiling 22 ms, which is much for 30 frames. Not looked into.
- `imageWants` (native 1515) takes 1 of the 6 ms of JavaScript in a load of `article.html`,
  which has no images.
- A suspicion from reading, about correctness and not speed: an exception in a
  compiled function's prologue (while it makes `this` or `arguments`) seems to
  reach the unwind code before `OFF_PREV_TMPL` and `OFF_PREV_FOBJ` are saved.
  Never seen to happen.
