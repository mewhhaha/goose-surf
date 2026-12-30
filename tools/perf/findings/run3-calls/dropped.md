# Leads that did not hold up

- **Collection:** 5 to 6% of minisearch, 2.5% of markdown-it, 1% of fuse. Not where the time is.
- **Functions that never get in:** what still runs in the plain interpreter is mostly the first 7 calls of a function, and `new` from there.
- **Taking the operands of an operation apart only where they are used** (188 arms in three loops): 0.97 to 1.04 times.
- **`wtime-aot --guard-pages`:** 0.95 to 1.03 times.
- **`object[text]` for a key that is absent** (fuse, 155,000 times): the loop gives up because `Object.prototype` is built only in part. Building it in full once did not make
  the single operation faster (68, 74 and 133 ns), nor a library that could be told from noise.
- **`text[i]` behind the end** (fuse, 142,000 times): answering `undefined` in the loop, 75 to 173 ns before and after. No gain to be seen.
- **Slower object and array literals with the trials:** one run said so (125 to 195 ns), the next the opposite (109 to 85). Noise.
