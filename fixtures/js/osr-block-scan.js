// Differential tests for block-env OSR and served scan/reduce loops.
// Compare cold/interpreted, OSR/compiled, and Node results across overflow,
// NaN, -0, holes, getters, resizing, closures, TDZ, exceptions, and GC.

// 1. Block-env OSR with inner helper function, nested let/const blocks,
//    arithmetic overflow, NaN, -0, and outer-outer closure capture.
T(() => {
  const show = v => Object.is(v, -0) ? '-0' : String(v);
  let capturedOuter = 7;
  function run(n, start) {
    function bump(x) { return x + 1; }
    function readOuter() { return capturedOuter; }
    let sum = start;
    let negZero = -0;
    for (let i = 0; i < n; i++) {
      const doubled = bump(i) * 2;
      if (i === 50) capturedOuter += 3;
      if (i % 17 === 0) {
        let nested = doubled + readOuter();
        for (let j = 0; j < 4; j++) {
          const inner = nested + j;
          sum += inner;
        }
      } else {
        sum += doubled;
      }
      if (i === n - 1) negZero = negZero * 1;
    }
    return [sum, show(negZero), readOuter()];
  }
  const cold = run(10, 0);
  const hot = run(600, 0);
  const ovf = run(600, 2147483640);
  const big = run(600, Number.MAX_SAFE_INTEGER - 10);
  const nan = run(600, NaN);
  const nz = run(0, -0);
  return [cold, hot, ovf, big, nan, nz];
});

// 2. Block-env OSR must preserve per-iteration closure capture when a closure
//    actually captures a block variable (must not flatten captured block env).
T(() => {
  const fns = [];
  for (let i = 0; i < 300; i++) {
    const k = i * 3;
    if (i % 50 === 0) fns.push(() => i + k);
  }
  return fns.map(f => f());
});

// 3. Block-env OSR with non-simple params, rest params, TDZ, try/catch/finally,
//    and uncaught exception unwinding out of an OSR'd block loop.
T(() => {
  function withRest(base = 5, ...rest) {
    function id(v) { return v; }
    let acc = base;
    for (let i = 0; i < 400; i++) {
      const idx = i % rest.length;
      acc += id(rest[idx]);
    }
    return acc;
  }
  function withTry(n, failAt) {
    function check(x) { return x * 2; }
    let out = 0, fin = 0;
    for (let i = 0; i < n; i++) {
      try {
        const v = check(i);
        if (i === failAt) throw new RangeError('boom:' + v);
        out += v;
      } catch (e) {
        out += e.message.length;
      } finally {
        fin += 1;
      }
    }
    return [out, fin];
  }
  function uncaught(n) {
    function tag(x) { return x + 10; }
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const v = tag(i);
      if (i === 350) throw new TypeError('esc:' + v);
      acc += v;
    }
    return acc;
  }
  function constAndBlockLoop(n) {
    function noop() {}
    let sum = 0;
    for (let i = 0; i < n; i++) {
      noop();
      const c = i;
      if (i === 250) {
        try {
          c = 1;
        } catch (e) {
          sum += e.name.length;
        }
      }
      {
        const inner = c + 1;
        sum += inner;
      }
    }
    return sum;
  }
  let esc = '';
  try { uncaught(500); } catch (e) { esc = e.name + ':' + e.message; }
  return [
    withRest(undefined, 1, 2, 3, 4),
    withTry(400, 320),
    esc,
    constAndBlockLoop(350),
  ];
});

// 4. Served JOP_SCAN_LOOP, JOP_SCAN_TRUTHY, JOP_SCAN_FILL, and JOP_REDUCE
//    called from a block-env OSR outer loop across NaN, -0, holes, getters,
//    resizing, and garbage collection during the loop.
T(() => {
  const show = v => Object.is(v, -0) ? '-0' : String(v);
  function find(arr, needle) {
    for (let i = 0; i < arr.length; i++) if (arr[i] === needle) return i;
    return -1;
  }
  function scanTruthy(arr, limit) {
    let count = 0;
    for (let i = 0; i < limit; i++) {
      if (!arr[i]) continue;
      count += i;
    }
    return count;
  }
  function fillStep(arr, start, step, val) {
    for (let i = start; i < arr.length; i += step) arr[i] = val;
    return arr.length;
  }
  function reduceRows(rows, want) {
    let sum = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.active && r.kind === want) sum += r.x * r.y;
      else sum -= r.x;
    }
    return sum;
  }
  const nums = Array.from({length: 120}, (_, i) => i === 40 ? NaN : i === 60 ? -0 : i);
  const objs = Array.from({length: 120}, (_, i) => ({id: i}));
  const rows = Array.from({length: 120}, (_, i) => ({
    x: i, y: (i % 5) + 1, active: i % 2 === 0, kind: i % 3 ? 'a' : 'b'
  }));
  const flags = new Array(120).fill(1);
  let out = 0;
  for (let i = 0; i < 400; i++) {
    out += find(objs, objs[i % 120]);
    out += find(nums, i % 120);
    if (i === 200) {
      // NaN must never match NaN; -0 must match +0.
      out += find(nums, NaN) * 1000 + find(nums, 0) * 10 + find(nums, -0);
    }
    if (i % 40 === 0) {
      fillStep(flags, 2, 3, 0);
      out += scanTruthy(flags, flags.length);
      fillStep(flags, 2, 3, 1);
    }
    if (i % 20 === 0) out += reduceRows(rows, 'a');
  }
  // Mutate with holes, getters, resizing, NaN, -0, and prototype accessors.
  delete nums[55];
  const proto = Object.create(Array.prototype);
  let protoGets = 0, protoSets = 0;
  Object.defineProperty(proto, 55, {
    get() { protoGets++; return 9999; },
    set(v) { protoSets += v; },
    configurable: true,
  });
  Object.setPrototypeOf(nums, proto);
  const holeFind = find(nums, 9999);
  const holeFlags = [0, 0, 0, 0, 0, 0];
  delete holeFlags[3];
  Object.setPrototypeOf(holeFlags, {3: 1});
  const holeTruth = scanTruthy(holeFlags, holeFlags.length);

  let getterCalls = 0;
  rows[70] = {active: true, kind: 'a', x: 2, get y() { getterCalls++; rows.length = 80; return 11; }};
  const afterResize = reduceRows(rows, 'a');
  rows[10] = {active: true, kind: 'a', x: NaN, y: 2};
  const afterNaN = reduceRows(rows, 'a');

  // -0 preservation in JOP_REDUCE.
  const zeros = Array.from({length: 40}, () => ({active: true, kind: 'a', x: -0, y: 1}));
  function reduceNegZero(arr) {
    let sum = -0;
    for (let i = 0; i < arr.length; i++) {
      const r = arr[i];
      if (r.active && r.kind === 'a') sum += r.x * r.y;
      else sum -= r.x;
    }
    return sum;
  }
  let nzRes = 0;
  for (let i = 0; i < 60; i++) nzRes = reduceNegZero(zeros);

  // GC pressure during a block-env OSR loop holding live objects in both outer & block vars.
  let gcAcc = 0;
  const keep = [];
  for (let i = 0; i < 4000; i++) {
    const box = {a: i, b: 's' + (i & 31)};
    if (i % 200 === 0) keep.push(box);
    gcAcc += find(objs, objs[i % 120]) + box.a;
  }
  return [
    out, holeFind, protoGets, protoSets, holeTruth,
    afterResize, getterCalls, show(afterNaN), show(nzRes),
    gcAcc, keep.length, keep[keep.length - 1].a,
  ];
});

// 5. Unrolled scan loop: hit/miss/hole across every mod-8 lane (0..7),
//    tail lengths 0..19, objects, non-zero numbers, +/-0, NaN, and +/-Infinity.
T(() => {
  function find(arr, needle) {
    for (let i = 0; i < arr.length; i++) if (arr[i] === needle) return i;
    return -1;
  }
  // Warm up find so it runs compiled on every check below.
  const warm = Array.from({length: 32}, (_, i) => i + 1);
  for (let w = 0; w < 60; w++) find(warm, 32);

  const res = [];
  for (let len = 0; len <= 19; len++) {
    const os = Array.from({length: len}, (_, i) => ({i}));
    const ns = Array.from({length: len}, (_, i) => i === 0 ? -0 : i + 0.5);
    let ok = 0;
    for (let i = 0; i < len; i++) {
      if (find(os, os[i]) === i) ok++;
      if (find(ns, ns[i]) === i) ok++;
    }
    if (find(os, {}) === -1) ok++;
    if (find(ns, 999) === -1) ok++;
    if (find(ns, NaN) === -1) ok++;
    if (len > 0 && find(ns, 0) === 0) ok++;
    res.push(ok);
  }
  // Holes at every lane 0..7 in a 24-element array backed by prototype values.
  const holes = [];
  for (let lane = 0; lane < 8; lane++) {
    const pos = 8 + lane;
    const arr = Array.from({length: 24}, (_, i) => i + 100);
    delete arr[pos];
    const p = Object.create(Array.prototype);
    let hits = 0;
    Object.defineProperty(p, pos, {get() { hits++; return 777; }, configurable: true});
    Object.setPrototypeOf(arr, p);
    holes.push([find(arr, 777), find(arr, 123), hits]);
  }
  // +/-Infinity and -0.0 match exact JS === semantics.
  const specials = [1, 2, 3, 4, 5, 6, 7, 8, -Infinity, Infinity, -0, NaN, 42];
  return [
    res, holes,
    find(specials, -Infinity),
    find(specials, Infinity),
    find(specials, 0),
    find(specials, -0),
    find(specials, NaN),
    find(specials, 42),
  ];
});
