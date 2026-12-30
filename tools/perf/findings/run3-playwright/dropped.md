# Tried and dropped

Base first, trial second, in ms.

- Shared cache table and unfused compares, without callable getters: role-count 1030 / 1034, text 372 / 368. Callable getters alone: role-count 936 / 944, text 372 / 336, aria 2665 / 2565. Only together do they help role searches.
- `trim` answered in the fast loop when there is nothing to trim, and short getters inlined in the page's world: role-count 826 / 818, trace no gain.
- Inlining only getters of up to 20 instructions: the same as inlining all.
- Giving `K.docs`, `K.xmlDocs` and `K.realms` a value at the start, so that reading them hits a cache: about 174,000 fewer exits a run, no gain (1032 / 1063, 831 / 826).
- More room before a collection (393,216 slots and 12 MiB): trace 1124 / 1044, fill 361 / 331, role-count nothing. A page then takes 81 to 108 MiB instead of 53 to 64.
- The click itself: hit testing is 37.5 ms of 20 clicks. 1,312 of 1,519 ms is the search (profiler build). By test id 20 clicks take 745, Chromium 663.
- The host as the cause of slow textContent: 12.5 of 251 ms.
- An early figure of 300 ns more per DOM read in an isolated world came from a noisy first run of `calls.mjs`. Don't use it.
