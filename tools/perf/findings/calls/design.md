# Design notes for the larger parts

All findings together, as one throwaway build: 28 npm packages 1.38 times faster (1.13 for redux to 1.77 for
markdown-it, by the fastest run), Octane about 2 times (richards 3.3, deltablue 3.0, raytrace 2.1, splay 1.9,
pdf.js 1.6). All results stayed the same; the 430 lines of fixtures/js and test-engine-gc.py agreed with the ordinary build.
No other tests were run on it.

## Calls

What is there: an interpreter with a stack (run_loop), and a second one with registers (es_jit.goose). The
second has the better instructions but pays at each edge: 7 to 14 arguments into a kernel, and frames that
the rest of the engine can read, written out before anything outside.

1. Do not use it for calls (`compiled-calls`, one line). This is the whole gain so far.
2. Do not use it for loops that call (15 lines).
3. Make the plain interpreter better: `loop-overhead`, `string-methods`, `absent-properties`, `switch-chain`.
4. Only then decide about the register code. To be worth using for functions it needs all of these:
   - one loop for all instructions, not three kernels with a dispatcher around them,
   - the frames written only when something can look at them (an error, the debugger, a collection, a call of
     page code), and then only those not yet written,
   - property misses, strings and globals answered in the loop: today a global that is in the cache still
     writes the frames first,
   - no limit of 255 outer variables, which excludes most bundles.
   Without the first two, allowing more functions makes programs slower. That was tried (dropped.md).

What can go wrong: Error.stack, the debugger and collection read es.frames. test-engine-gc.py and the debugger
tests cover much of it. A numeric function without a loop, called very often, would lose from step 1; none was found.

## Dispatch

Order, each step measurable alone:

1. Counters of run_loop into a struct passed by reference, so that they stay in memory.
2. Cold operations and OP_BREAK in the default arm: one range test instead of three tests.
3. `if ok { continue; }` at the end of each arm. Step 1 and the debugger checks gave 1.05 times, steps 2 and 3 another 1.07.
4. Combined operations for the common pairs. A local or a constant followed by + - * / was in the trial; it is not
   measured apart. GET_LOCAL is 13 to 39% of all operations, so pairs that begin with it come first.

What can go wrong: breakpoints and stepping, since debug_skip_once_pc is reset by the check that goes away.

## Collection of young objects

The most it can give is in dropped.md: nothing on real packages, 1.2 to 1.3 times on programs that only allocate.
If it is wanted later:

- gc_task already treats everything older than the script as used. It needs no notes of old objects that point to
  new ones, because it goes through all old objects. That is also why moving its border up after each collection saves nothing.
- A real one needs such notes at each write into es.props, es.els, es.env_vals and es.mapents, in some hundred places,
  and one forgotten place frees a live object. First step: a debug mode that marks in full after each short collection
  and compares.
- A smaller window without the notes is dangerous: see the last line under Collection in dropped.md.
