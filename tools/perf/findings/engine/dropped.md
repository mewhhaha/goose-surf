# Leads that did not hold up

Real but smaller problems are in [more.json](more.json), in the form of `findings.json`.
`goose` there is the version with compiled code (25bc5f1), `goose_now` the one without (6a32e8e).

## Gone with the compiled code

- `exits`: compiled code paid 250 ns for each request to the VM. There is no compiled code now; Math.sin (81 ms for 400,000) costs little more than Math.floor (70).
- `async-loop`: async functions, generators and functions with a class were never compiled. Now nothing is; 131 ms async, 107 plain.
- `template-number`: `${number}` left compiled code. Now 74 ms for 200,000, in line with `+`.
- `derived-class`: `extends` made `new` nine times slower. Now 1.5 times (47 ms against 32).
- `delete-last`: adding and deleting a key of a large object walked all keys, because compiled code did not note the key before it. Now 2.0 ms for 16,000 keys, was 217.
- `random`: 64 KB of random bytes took 102 ms, now 3.2. It still asks for a seed per 8 bytes (src/ks_web.goose:2436), but that is cheap now.

## Ideas for the interpreter that gained nothing

- Compiling with a profile (wtime-aot --pgo-gen and --pgo-use): 0 to 9% in loops, less than --whole-program, which had no effect together with it.
- Larger caches for property sites (16,384 instead of 1,024): 0 to 5%, within the noise for most libraries.
- Marking the one-line helpers `inline` without --whole-program: 0 to 4%, and 20% only in loops that run a prepared shortcut (es_tier.goose).
- Reading the fields of a function at once in enter_frame: nothing.
- --unsafe-no-memory-checks and --unsafe-no-index-checks were not tried: they would remove the protection against pages that attack the engine.

## Round 1 leads

Measured on the version with compiled code, and not again.

- Prototype chains deeper than 40: no cost at 60 levels (8 ns a read). Beyond 64 a read takes 2 µs, but no real page or library came near that.
- js 5, sorting with a comparator: 20,000 elements take 36 ms against 7, nearly linear. The calls of the comparator are the work.
- js 7, Date.now: 280 ns a call, all of it the exit from compiled code. Gone now.
- js 8, `match` with /g: 3 ms against 0.5 for 20,000 words. Too small.
- native 5, Math.imul: true, 25 ns against 1, but even a hash over 100 KB loses only 2.5 ms.
- native 9, array spread: `a = [...a, x]` is quadratic by nature, in Chromium too. Copying whole blocks changed nothing (33 to 43 ms against 29 to 46).
- memory 9, collecting too often: letting the heap grow by a million more slots between collections gained nothing. The cost is in walking the whole store, see `garbage-heap`.
- memory 10, buffers: 1,000 of 100 KB take 96 ms against 28 in total, the slowest 0.5 ms. No pause to notice.
- Compile time of large scripts: TypeScript 287 ms against 247, Babel 184 against 147. Fine.
- Parsers and compilers (Babel, TypeScript, acorn, prettier, terser): 5 to 9 times slower than Chromium, but the time is spread over compiled code and its helpers. No single cause.
- Sorting numbers, JSON, building strings, Map and Set without deletions: nothing that grows wrongly.
