// The caller gets the same unfinished result, including lazy value getters.
// The delegate can handle a throw or delay a return and keep yielding.
for (const mode of ['next', 'throw', 'return']) {
  for (const done of [false, true]) T(() => {
    const log = [];
    const result = {done, get value() { log.push('read'); return 7; }};
    const inner = {
      [Symbol.iterator]() { return this; },
      next(v) {
        if (log.length) { log.push(v); return result; }
        log.push('start');
        this.next = () => { throw Error('next was not cached'); };
        return {done:false};
      },
      throw(v) { log.push(v); return result; },
      return(v) { log.push(v); return result; },
    };
    function* outer() {
      try { return 1 + (yield* inner); } finally { log.push('finally'); }
    }
    const it = outer();
    it.next();
    const r = it[mode](42);
    return [r === result, r.done, log.slice(), r.value];
  });
}
for (const mode of ['throw', 'return']) {
  for (const method of [null, 1, () => 1, () => { throw RangeError(); }]) T(() => {
    const log = [];
    const inner = {
      [Symbol.iterator]() { return this; },
      next() { return {}; },
      return() { log.push('close'); return {}; },
      [mode]: method,
    };
    function* outer() {
      try { yield* inner; } catch (e) { log.push(e.name); }
      finally { log.push('finally'); }
    }
    const it = outer();
    it.next();
    return [it[mode](42), log];
  });
}
T(() => [...(function* () { yield* [1, 2, 3]; })()]);
