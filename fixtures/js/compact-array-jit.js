// Differential tests for compact filled array (el_len > el_cap) JIT fast paths:
// overflow, NaN, -0, holes, getters/setters, frozen/sealed/non-extensible,
// resizing/shrinking/expanding, prototype elements, and GC during loop.
T(() => {
  const show = v => Object.is(v, -0) ? '-0' : String(v);
  function scatterWrite(a, stride, n, base) {
    for (let i = 0; i < n; i++) a[3 + i * stride] = base + i;
  }
  function scatterRead(a, stride, n) {
    let s = 0;
    for (let i = 0; i < n; i++) {
      const idx = 3 + i * stride;
      s += a[idx - 1] + a[idx] + a[idx + 1];
    }
    return s;
  }
  function truthyRead(a, stride, n) {
    let c = 0;
    for (let i = 0; i < n; i++) {
      if (a[3 + i * stride]) c++;
      if (a[4 + i * stride]) c += 2;
    }
    return c;
  }
  // Warm up on a large compact array, exercising multiple override-table grows.
  const a = new Array(200000).fill(1);
  scatterWrite(a, 193, 600, 10);
  const r1 = scatterRead(a, 193, 600);
  const t1 = truthyRead(a, 193, 600);
  // Overwrite existing override slots (update in place, no table growth).
  scatterWrite(a, 193, 600, 100);
  const r2 = scatterRead(a, 193, 600);

  // Special values: NaN, -0, overflow, Infinity, undefined, objects.
  const b = new Array(50000).fill(-0);
  b[100] = NaN;
  b[200] = -0;
  b[300] = 2147483647 + 5;
  b[400] = Infinity;
  function readAt(arr, k) {
    let r;
    for (let i = 0; i < 80; i++) r = arr[k];
    return r;
  }
  function writeAt(arr, k, v) {
    for (let i = 0; i < 80; i++) arr[k] = v;
  }
  const specials = [
    show(readAt(b, 0)),
    show(readAt(b, -0)),
    show(readAt(b, 100)),
    show(readAt(b, 200)),
    show(readAt(b, 300)),
    show(readAt(b, 400)),
    show(readAt(b, -1)),
    show(readAt(b, 1.5)),
    show(readAt(b, NaN)),
    show(readAt(b, 50000)),
  ];

  // Holes & prototype getters/setters on compact arrays.
  const h = new Array(30000).fill(7);
  h[50] = 99;
  delete h[50];
  delete h[100];
  const proto = Object.create(Array.prototype);
  let pGets = 0, pSets = 0;
  Object.defineProperty(proto, 50, {
    get() { pGets++; return 777; },
    set(v) { pSets += v; },
    configurable: true,
  });
  Object.setPrototypeOf(h, proto);
  const holeGet = readAt(h, 50);
  writeAt(h, 50, 3);
  const plainGet = readAt(h, 51);
  const delGet = readAt(h, 100);

  // Own accessor on compact array must not be bypassed.
  const acc = new Array(30000).fill(5);
  let ownGets = 0, ownSets = 0;
  Object.defineProperty(acc, 77, {
    get() { ownGets++; return 555; },
    set(v) { ownSets += v; },
    configurable: true,
  });
  const ownG = readAt(acc, 77);
  writeAt(acc, 77, 2);

  // Frozen, sealed, and non-extensible compact arrays (strict mode).
  function strictWrite(arr, k, v) {
    'use strict';
    for (let i = 0; i < 60; i++) arr[k] = v;
    return arr[k];
  }
  const frz = Object.freeze(new Array(20000).fill(4));
  let frzErr = '';
  try { strictWrite(frz, 10, 9); } catch (e) { frzErr = e.name; }
  const sealed = Object.seal(new Array(20000).fill(4));
  const sealedOk = strictWrite(sealed, 10, 12);
  const sparseNonExt = Object.preventExtensions(new Array(20000));
  let nonExtErr = '';
  try { strictWrite(sparseNonExt, 10, 12); } catch (e) { nonExtErr = e.name; }

  // Shrinking & growing length + GC during loop on compact array.
  const g = new Array(100000).fill(2);
  let gcSum = 0;
  for (let i = 0; i < 400; i++) {
    const idx = 5 + i * 211;
    g[idx] = {v: i};
    if (i === 200) g.length = 50000;
    if (i === 250) g.length = 100000;
    const v = g[idx];
    gcSum += typeof v === 'object' ? v.v : (v === undefined ? -1 : v);
  }

  return [
    r1, t1, r2, specials,
    holeGet, pGets, pSets, plainGet, delGet,
    ownG, ownGets, ownSets,
    frzErr, frz[10], sealedOk, nonExtErr, 10 in sparseNonExt,
    gcSum, g.length, g[99999],
  ];
});
