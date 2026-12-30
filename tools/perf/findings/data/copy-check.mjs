// Is a copied value the same as in Chromium? Values of every kind through structuredClone and
// through a worker and back; prints what differs.   node tools/perf/findings/data/copy-check.mjs
import { Client, launch } from '../../host/scenarios.mjs';
const page = async () => {
  const show = (v, seen = new Map()) => {
    if (typeof v === 'string') return JSON.stringify(v);
    if (Object.is(v, -0)) return '-0';
    if (typeof v !== 'object' || v === null) return typeof v + ':' + String(v);
    if (seen.has(v)) return '#' + seen.get(v); seen.set(v, seen.size);
    const kind = Object.prototype.toString.call(v), own = Reflect.ownKeys(v).filter(k => k !== 'length' && k !== 'stack' && !(ArrayBuffer.isView(v) && !isNaN(k))).map(k => { const d = Object.getOwnPropertyDescriptor(v, k); return String(k) + (d.writable ? 'w' : '') + (d.enumerable ? 'e' : '') + (d.configurable ? 'c' : '') + '=' + show(d.value, seen); });
    const inside = v instanceof Map ? [...v].map(e => e.map(x => show(x, seen)).join('>')) : v instanceof Set ? [...v].map(x => show(x, seen)) : v instanceof Date ? [String(+v)] : v instanceof ArrayBuffer ? [[...new Uint8Array(v)].join()] : ArrayBuffer.isView(v) ? [v.byteOffset, v.byteLength, show(v.buffer, seen)] : v instanceof RegExp ? [String(v)] : v instanceof Blob ? [v.size, v.type] : [];
    return `${kind}${Object.getPrototypeOf(v) === Object.prototype ? '' : Object.getPrototypeOf(v)?.constructor?.name}(${v.length ?? ''})[${inside}]{${own}}`;
  };
  const cyc = { a: 1 }; cyc.me = cyc; cyc.list = [cyc, { deep: cyc }];
  const same = { x: 1 }, buf = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  class K { constructor() { this.a = 1; } get b() { return 2; } }
  let order = '';
  const values = {
    numbers: [0, -0, 1, -1, 1.5, NaN, Infinity, -Infinity, 4294967295, 4294967296, 1e300, 2 ** 53], strings: ['', 'a', '\u00e9', '\u4e00', '\ud800', '\u{1f600}', 'x'.repeat(300)], words: [undefined, null, true, false], big: [1n, -(2n ** 70n)],
    holes: [1, , 3], sparse: (() => { const a = []; a[5000] = 1; return a; })(), named: Object.assign([1, 2], { k: 'v' }), keys: { 2: 'b', 1: 'a', z: 1, 'a b': 2, '': 3, __proto__x: 4, ['__proto__']: 5 }, order: { z: 1, a: 2, 10: 3, 9: 4 },
    cyc, shared: [same, same], map: new Map([[same, [same]], ['k', new Map([[NaN, -0]])]]), set: new Set([1, 'a', same]), date: [new Date(5), new Date(NaN)], re: /a+/gi, boxed: [Object(1), Object('s'), Object(true), Object(1n)],
    error: Object.assign(new RangeError('no'), { extra: 1 }), views: [buf, buf.subarray(2, 5), new DataView(buf.buffer, 1, 3), new Float64Array([1.5]), new Uint16Array(buf.buffer, 2, 2)], buffer: buf.buffer, klass: new K, nullproto: Object.assign(Object.create(null), { a: 1 }),
    hidden: Object.defineProperty({ a: 1 }, 'h', { value: 2 }), symbol: { [Symbol('s')]: 1, a: 1 }, getter: { get g() { order += 'g'; return 7; }, get h() { order += 'h'; return 8; } }, frozen: Object.freeze({ a: Object.freeze([1]) }), args: (function () { return arguments; })(1, 2), blob: new Blob(['abc'], { type: 't/x' }), many: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['k' + i, i])), deep: (() => { let o = {}; for (let i = 0; i < 900; i++) o = { o }; return o; })(),
    func: { f() {} }, sym: [Symbol('q')], node: { n: document.body }, promise: Promise.resolve(), weak: new WeakMap, proxy: new Proxy({ a: 1 }, {}),
  };
  const w = new Worker(URL.createObjectURL(new Blob(['onmessage=e=>postMessage(e.data)']))), out = {};
  const there = v => new Promise((ok, no) => { w.onmessage = e => ok(e.data); w.onmessageerror = () => no(Error('messageerror')); w.postMessage(v); setTimeout(() => no(Error('no answer')), 2000); });
  for (const [k, v] of Object.entries(values)) {
    const said = k === 'error' ? e => e : e => e; // message texts of exceptions are compared too
    try { out['clone ' + k] = show(structuredClone(v)); } catch (e) { out['clone ' + k] = said(e.name + ' ' + e.message); }
    try { out['worker ' + k] = show(await there(v)); } catch (e) { out['worker ' + k] = e.name; }
  }
  out.getters = order;
  const b = new ArrayBuffer(8), back = new Promise(ok => { w.onmessage = e => ok(e.data.b.byteLength); }); w.postMessage({ b }, [b]); out.moved = b.byteLength + ' ' + await back;
  const d = new Uint8Array(4); w.postMessage(d.buffer, [d.buffer]); try { w.postMessage(d); out.detached = 'sent'; } catch (e) { out.detached = e.name; }
  const seen = []; w.onmessage = e => seen.push(show(e.data)); const o = { i: 0 }; for (let i = 0; i < 50; i++) { o.i = i; w.postMessage(i % 7 ? o : i % 3 ? [o] : new Blob(['x' + i])); } await new Promise(ok => setTimeout(ok, 300)); out.ordered = seen.join();
  return out;
};
const all = {};
for (const kind of ['chromium', 'goose']) {
  const b = await launch(kind), c = await Client.open(b), { targetId } = await c.send('Target.createTarget', { url: 'about:blank' }), { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
  const r = await c.send('Runtime.evaluate', { expression: `(${page})()`, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) console.log(kind, r.exceptionDetails.exception?.description); all[kind] = r.result.value ?? {}; c.close(); await b.stop();
}
let bad = 0;
for (const k of Object.keys(all.chromium)) if (all.chromium[k] !== all.goose[k]) { bad++; console.log(`${k}\n  chromium ${String(all.chromium[k]).slice(0, 260)}\n  goose    ${String(all.goose[k]).slice(0, 260)}`); }
console.log(`${Object.keys(all.chromium).length} values, ${bad} differ`); process.exit();
