# Leads that did not hold up

All numbers are from throwaway builds against the ordinary one, or against the same build without the change.
The noise between two equal builds was about 1% on the fastest runs, sometimes more than 20% on medians.

## Collection

- `gc-arrays`, collecting new objects by themselves: not worth it now. With collection during a script switched off completely, the most any such collector could give, d3, js-yaml, postcss and immutable were the same (0.99 to 1.00) and only programs that do little but allocate gained 1.2 to 1.3 times (Octane splay 1.31). It is 2 to 16% of a profile, but much of that runs between tasks. See design.md.
- A cost that grows with what the page keeps: hardly. 60,000 elements in the manner of React: 86 ms with nothing kept, 123 with 400,000 objects kept. 1000 small tasks: 203 and 293 ms.
- Writing only two fields of a dead slot instead of 90 bytes: nothing.
- Collecting after 2 or 8 MB instead of 32, to stay in the processor's cache: 5 to 9% slower with a small heap; with 400,000 objects kept the comparison did not end in 80 s.

## Calls and register code

- Functions that use an outer variable numbered above 255 are never compiled (es_jit.goose:478): 75% of lodash's interpreted operations, 57% of d3's. Allowing them made lodash 14%, d3 15% and terser 9% *slower*, for the reason in `compiled-calls`. Look again only after design.md is done.
- Other operations the compiler refuses (`a[i] += x`, `instanceof`, destructuring, defaults, `?.`, try, making closures): the same.
- A shorter way to set up plain functions in enter_frame, without `arguments`, `this` boxing or a copied frame: 0 to 1%. The first round saw the same for reading the fields at once.
- Hot code that overwrites a built-in without keeping the original for the engine's own scripts (es_jit.goose:3048 only refuses seed_idx >= 0): could not be made to happen with 11 functions.

## Properties

- Larger tables for the inline caches (16,384 and 8192 sites for fields and prototypes instead of 1024 and 512): babel and acorn 4 to 5%, seven others 0 to 1%.
- SMALL_PROPS 48 by itself: acorn 22% slower. Part of `absent-properties`.

## Language features

About 90 small cases at one, two and four times the size. Only `unshift` grew faster than its input (15 / 56 / 227 ms), as the known `shift` does.

- Array destructuring: 250 to 300 ns for `const [a, b, c] = list` and `[a, b] = [b, a]`, through the general iterator. 1% of any package looked at.
- EventTarget: about 15 microseconds per dispatch, in the engine's own script. A page would need thousands per second.
- `class extends`, call and apply, generators, async functions, closures, spread, Map and Set, JSON, sort, template strings, try and catch: slower than Chromium by the usual factor of the interpreter, nothing of their own.
- Loading large scripts: 23 to 39 ms for 1 to 1.7 MB (terser, mathjs, babel), twice Chromium. No finding.

## Not finished

- typescript as a workload did not run in the bundle; Octane box2d and regexp did not run in the harness, in Chromium either.
- BigInt and Intl were left out on purpose.
