// Independent regression controls for #502 (timing IDL, WebGL overloads, and
// WebAssembly memory64/table64 64-bit address precision and growth bounds).
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const isChromium = process.argv.includes('--chromium');

// Shared browser/worker contract runner.
function runContracts(isWorker, isChromiumFlag) {
  const tryErr = f => { try { f(); return null; } catch (e) { return e.name; } };
  const uleb = n => {
    const out = [];
    do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n);
    return out;
  };
  const section = (id, body) => [id, ...uleb(BigInt(body.length)), ...body];
  const header = [0, 97, 115, 109, 1, 0, 0, 0];

  // 1. Timing IDL & exposure controls (hr-time, navigation-timing).
  const perfDesc = Object.getOwnPropertyDescriptor(isWorker ? WorkerGlobalScope.prototype : self, 'performance');
  const origin = performance.timeOrigin;
  const t0 = performance.now();
  const t1 = performance.now();
  const timing = {
    replaceable: Boolean(perfDesc && typeof perfDesc.get === 'function' && typeof perfDesc.set === 'function'
      && perfDesc.enumerable && perfDesc.configurable),
    clock: [Number.isFinite(origin), origin === performance.timeOrigin, t0 >= 0 && t1 >= t0],
    jsonKeys: Object.keys(performance.toJSON()).sort(),
    noWorklet: ['AudioWorkletGlobalScope' in self, 'WorkletPerformance' in self],
    navExposed: ['PerformanceNavigationTiming', 'PerformanceTiming', 'PerformanceNavigation', 'PerformanceTimingConfidence']
      .map(k => k in self),
    protoNav: ['timing' in Performance.prototype, 'navigation' in Performance.prototype],
    receiver: [
      tryErr(() => Performance.prototype.now.call({})),
      tryErr(() => Object.getOwnPropertyDescriptor(Performance.prototype, 'timeOrigin').get.call({})),
    ],
  };
  if (!isWorker) {
    const nav = performance.getEntriesByType('navigation')[0];
    timing.windowNav = [
      performance.timing instanceof PerformanceTiming,
      performance.navigation instanceof PerformanceNavigation,
      nav instanceof PerformanceNavigationTiming,
      performance.timing === performance.timing,
      performance.navigation === performance.navigation,
      tryErr(() => Object.getOwnPropertyDescriptor(Performance.prototype, 'timing').get.call({})),
      tryErr(() => Object.getOwnPropertyDescriptor(Performance.prototype, 'navigation').get.call({})),
    ];
  }

  // 2. WebGL IDL & overload controls.
  const webgl = {
    exposed: ['WebGLRenderingContext', 'WebGL2RenderingContext', 'WebGLObject', 'WebGLContextEvent'].map(k => typeof self[k]),
    arities: {
      gl1BufferData: WebGLRenderingContext.prototype.bufferData.length,
      gl2BufferData: WebGL2RenderingContext.prototype.bufferData.length,
      gl1BufferSubData: WebGLRenderingContext.prototype.bufferSubData.length,
      gl2BufferSubData: WebGL2RenderingContext.prototype.bufferSubData.length,
      gl1TexImage2D: WebGLRenderingContext.prototype.texImage2D.length,
      gl2TexImage2D: WebGL2RenderingContext.prototype.texImage2D.length,
      gl2TexImage3D: WebGL2RenderingContext.prototype.texImage3D.length,
      gl2TexSubImage3D: WebGL2RenderingContext.prototype.texSubImage3D.length,
      gl1ReadPixels: WebGLRenderingContext.prototype.readPixels.length,
      gl2ReadPixels: WebGL2RenderingContext.prototype.readPixels.length,
    },
    receivers: [
      tryErr(() => WebGLRenderingContext.prototype.bufferData.call({}, 34962, 16, 35044)),
      tryErr(() => WebGL2RenderingContext.prototype.bufferData.call({}, 34962, 16, 35044)),
      tryErr(() => WebGL2RenderingContext.prototype.texImage3D.call({}, 0, 0, 0, 0, 0, 0, 0, 0, 0, null)),
      tryErr(() => Object.getOwnPropertyDescriptor(WebGLRenderingContext.prototype, 'canvas').get.call({})),
      tryErr(() => Object.getOwnPropertyDescriptor(WebGL2RenderingContext.prototype, 'canvas').get.call({})),
    ],
    tooFewArgs: [
      tryErr(() => WebGL2RenderingContext.prototype.texImage3D.call({}, 0, 0, 0, 0, 0, 0, 0, 0, 0)),
    ],
  };
  if (!isChromiumFlag) {
    const labelDesc = Object.getOwnPropertyDescriptor(WebGLObject.prototype, 'label');
    webgl.label = [
      Boolean(labelDesc && typeof labelDesc.get === 'function' && typeof labelDesc.set === 'function'),
      tryErr(() => labelDesc.get.call({})),
      tryErr(() => labelDesc.set.call({}, 'x')),
    ];
  }
  if (!isWorker) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const gl = canvas.getContext('webgl', {antialias: false, preserveDrawingBuffer: true});
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.getError();
    const state = () => [gl.getError(), gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE)];
    gl.bufferData(gl.ARRAY_BUFFER, null, gl.STATIC_DRAW);
    const onNull = state();
    gl.bufferData(gl.ARRAY_BUFFER, 16, gl.STATIC_DRAW);
    const onNum = state();
    gl.bufferData(gl.ARRAY_BUFFER, '24', gl.STATIC_DRAW);
    const onStr = state();
    gl.bufferData(gl.ARRAY_BUFFER, {valueOf() { return 20; }}, gl.STATIC_DRAW);
    const onValueOf = state();
    gl.bufferData(gl.ARRAY_BUFFER, true, gl.STATIC_DRAW);
    const onBool = state();
    gl.bufferData(gl.ARRAY_BUFFER, NaN, gl.STATIC_DRAW);
    const onNaN = state();
    gl.bufferData(gl.ARRAY_BUFFER, Infinity, gl.STATIC_DRAW);
    const onInf = state();
    gl.bufferData(gl.ARRAY_BUFFER, -Infinity, gl.STATIC_DRAW);
    const onNInf = state();
    gl.bufferData(gl.ARRAY_BUFFER, {byteLength: 16}, gl.STATIC_DRAW);
    const onPlainObj = state();
    gl.bufferData(String(gl.ARRAY_BUFFER), 8, String(gl.STATIC_DRAW));
    const onStrEnum = state();
    gl.bufferData(gl.ARRAY_BUFFER, -1, gl.STATIC_DRAW);
    const onNeg = state();
    gl.bufferData(gl.ARRAY_BUFFER, undefined, gl.STATIC_DRAW);
    const onUndef = state();
    const onBigInt = tryErr(() => gl.bufferData(gl.ARRAY_BUFFER, 16n, gl.STATIC_DRAW));
    const onShortArgs = tryErr(() => gl.bufferData(gl.ARRAY_BUFFER, 16));
    gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array([1, 2, 3, 4]).subarray(1, 3), gl.STATIC_DRAW);
    const onSubarray = state();
    gl.bufferData(gl.ARRAY_BUFFER, new ArrayBuffer(12), gl.STATIC_DRAW);
    const onAB = state();
    const dvBuf = new ArrayBuffer(8);
    gl.bufferData(gl.ARRAY_BUFFER, new DataView(dvBuf, 2, 4), gl.STATIC_DRAW);
    const onDV = state();
    const subNull = tryErr(() => gl.bufferSubData(gl.ARRAY_BUFFER, 0, null));
    const subUndef = tryErr(() => gl.bufferSubData(gl.ARRAY_BUFFER, 0, undefined));

    const cs0 = [gl.drawingBufferColorSpace, gl.unpackColorSpace];
    gl.drawingBufferColorSpace = 'display-p3';
    gl.drawingBufferColorSpace = 'invalid-space';
    const cs1 = gl.drawingBufferColorSpace;

    // Verify rendered pixel from bufferData + bufferSubData overload upload.
    const program = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, 'attribute vec2 p; void main(){gl_Position=vec4(p,0.0,1.0);}'],
      [gl.FRAGMENT_SHADER, 'precision mediump float; void main(){gl_FragColor=vec4(0.0,1.0,0.0,1.0);}'],
    ]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(program, sh);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bufferData(gl.ARRAY_BUFFER, '24', gl.DYNAMIC_DRAW);
    const verts = new Float32Array([9, -1, -1, 1, -1, -1, 1, 9]);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts.subarray(1, 7));
    verts.fill(0);
    const loc = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Uint8Array(4);
    gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.deleteBuffer(b);

    webgl.runtime = {
      onNull, onNum, onStr, onValueOf, onBool, onNaN, onInf, onNInf, onPlainObj,
      onStrEnum, onNeg, onUndef, onBigInt, onShortArgs, onSubarray, onAB, onDV,
      subNull, subUndef, cs0, cs1, pixel: [...px],
    };
  }

  // 3. WebAssembly memory64 / table64 controls.
  // 3a. Wasm-internal memory.grow / table.grow boundary alternatives
  //     (mirroring memory_grow64.wast:103-108 and table_grow64.wast:44-49).
  const memMod = new WebAssembly.Module(new Uint8Array([
    ...header,
    ...section(1, [2, 0x60, 1, 0x7e, 1, 0x7e, 0x60, 0, 1, 0x7e]),
    ...section(3, [2, 0, 1]),
    ...section(5, [1, 4, 1]), // memory64 initial=1, unbounded
    ...section(7, [2, 4, 103, 114, 111, 119, 0, 0, 4, 115, 105, 122, 101, 0, 1]),
    ...section(10, [2, 6, 0, 0x20, 0, 0x40, 0, 0x0b, 4, 0, 0x3f, 0, 0x0b]),
  ]));
  const memInst = new WebAssembly.Instance(memMod).exports;
  const memOver = memInst.grow(281474976710656n); // 2^48: must fail (-1n)
  const memSizeAfterOver = memInst.size();
  const memMaxAlt = memInst.grow(281474976710655n); // 2^48 - 1: either -1n or 1n
  const memSizeAfterAlt = memInst.size();
  const memAltOk = (memMaxAlt === -1n && memSizeAfterAlt === 1n)
    || (memMaxAlt === 1n && memSizeAfterAlt === 281474976710656n);
  const memRecover = memInst.grow(1n);
  const memSizeAfterRecover = memInst.size();

  const tabMod = new WebAssembly.Module(new Uint8Array([
    ...header,
    ...section(1, [2, 0x60, 1, 0x7e, 1, 0x7e, 0x60, 0, 1, 0x7e]),
    ...section(3, [2, 0, 1]),
    ...section(4, [1, 0x70, 4, 1]), // table64 funcref initial=1, unbounded
    ...section(7, [2, 4, 103, 114, 111, 119, 0, 0, 4, 115, 105, 122, 101, 0, 1]),
    ...section(10, [2, 9, 0, 0xd0, 0x70, 0x20, 0, 0xfc, 15, 0, 0x0b, 5, 0, 0xfc, 16, 0, 0x0b]),
  ]));
  const tabInst = new WebAssembly.Instance(tabMod).exports;
  const tabOver = tabInst.grow(-1n); // u64::MAX: must fail (-1n)
  const tabSizeAfterOver = tabInst.size();
  const tabMaxAlt = tabInst.grow(-2n); // u64::MAX - 1: either -1n or 1n
  const tabSizeAfterAlt = tabInst.size();
  const tabAltOk = (tabMaxAlt === -1n && tabSizeAfterAlt === 1n)
    || (tabMaxAlt === 1n && tabSizeAfterAlt === -1n);
  const tabRecover = tabInst.grow(1n);
  const tabSizeAfterRecover = tabInst.size();

  // 3b. JS API 64-bit BigInt address precision & no-wraparound regressions.
  const jsMem = new WebAssembly.Memory({address: 'i64', initial: 1n});
  const jsMemGrowU64Max = tryErr(() => jsMem.grow(18446744073709551615n));
  const jsMemGrow2p63 = tryErr(() => jsMem.grow(9223372036854775808n));
  const jsMemGrow2p48m1 = tryErr(() => jsMem.grow(281474976710655n));
  const jsMemSizeUnchanged = jsMem.buffer.byteLength;
  const jsMemGrow1 = jsMem.grow(1n);
  const jsMemSizeAfterGrow = jsMem.buffer.byteLength;

  const jsTab = new WebAssembly.Table({address: 'i64', element: 'externref', initial: 1n});
  const jsTabGrowU64Max = tryErr(() => jsTab.grow(18446744073709551615n));
  const jsTabGrow2p63 = tryErr(() => jsTab.grow(9223372036854775808n));
  const jsTabLenUnchanged = jsTab.length;
  const jsTabGrow1 = jsTab.grow(1n, 'ok');
  const jsTabGet1 = jsTab.get(1n);

  const makeTableImportMod = max => new WebAssembly.Module(new Uint8Array([
    ...header,
    ...section(2, [1, 1, 109, 1, 116, 1, 0x6f, 5, 0, ...uleb(max)]),
  ]));
  const tab2p53p1 = new WebAssembly.Table({address: 'i64', element: 'externref', initial: 0n, maximum: 9007199254740993n});
  const tabU64Max = new WebAssembly.Table({address: 'i64', element: 'externref', initial: 0n, maximum: 18446744073709551615n});
  const link2p53p1TooBig = tryErr(() => new WebAssembly.Instance(makeTableImportMod(9007199254740992n), {m: {t: tab2p53p1}}));
  const link2p53p1Exact = tryErr(() => new WebAssembly.Instance(makeTableImportMod(9007199254740993n), {m: {t: tab2p53p1}}));
  const linkU64MaxTooBig = tryErr(() => new WebAssembly.Instance(makeTableImportMod(18446744073709551614n), {m: {t: tabU64Max}}));
  const linkU64MaxExact = tryErr(() => new WebAssembly.Instance(makeTableImportMod(18446744073709551615n), {m: {t: tabU64Max}}));

  const exportedTabMod = new WebAssembly.Module(new Uint8Array([
    ...header,
    ...section(4, [1, 0x6f, 5, 0, ...uleb(18446744073709551615n)]),
    ...section(7, [1, 1, 116, 1, 0]),
  ]));
  const exportedTab = new WebAssembly.Instance(exportedTabMod).exports.t;
  const typeReflection = tab2p53p1.type ? [
    tab2p53p1.type().maximum === 9007199254740993n,
    tabU64Max.type().maximum === 18446744073709551615n,
    exportedTab.type().maximum === 18446744073709551615n,
    exportedTab.length === 0n,
  ] : null;

  const resizeMem = new WebAssembly.Memory({address: 'i64', initial: 1n, maximum: 2n});
  const resizeBuf = resizeMem.toResizableBuffer();
  const resizeBefore = [resizeBuf.resizable, resizeBuf.byteLength, resizeBuf.maxByteLength];
  resizeBuf.resize(131072);
  const resizeAfter = [resizeBuf.byteLength, resizeMem.buffer === resizeBuf];

  // Distinguish invalid JS addresses from valid addresses outside this instance.
  const check = (name, f, expected = null) => {
    const actual = tryErr(f);
    if (actual !== expected) throw new Error(`${name}: expected ${expected}, got ${actual}`);
  };
  const makeMem = (initial, maximum) => new WebAssembly.Memory({address:'i64', initial, maximum});
  const makeTab = (initial, maximum) => new WebAssembly.Table({address:'i64', element:'externref', initial, maximum});
  const boundedMem = makeMem(1n, 2n), boundedTab = makeTab(1n, 2n);
  for (const x of [-1n, 0n, 1n, 2n**32n-1n, 2n**32n, 2n**53n-1n, 2n**53n, 2n**53n+1n,
      2n**63n-1n, 2n**63n, 2n**64n-1n, 2n**64n, 2n**100n, -(2n**64n)]) {
    let invalid = null, tooLarge = null;
    if (x < 0n || x >= 2n**64n) invalid = 'TypeError';
    if (x > 1n) tooLarge = 'RangeError';
    const failure = invalid || tooLarge;
    check('table initial '+x, () => makeTab(x), failure);
    check('memory initial '+x, () => makeMem(x), failure);
    check('table maximum '+x, () => makeTab(0n, x), invalid);
    // Chromium 1259 rejects even the two 32-bit boundary maxima here.
    // Surf accepts declarations up to the Wasm memory64 limit of 2^48 pages.
    let memoryLimit = invalid;
    if (!invalid && (x > 2n**48n || (isChromiumFlag && x >= 2n**32n-1n))) memoryLimit = 'RangeError';
    check('memory maximum '+x, () => makeMem(0n, x), memoryLimit);
    check('table get '+x, () => jsTab.get(x), failure);
    check('table set '+x, () => jsTab.set(x, 'value'), failure);
    check('memory grow '+x, () => boundedMem.grow(x), failure);
    check('table grow '+x, () => boundedTab.grow(x), failure);
    if (!invalid && jsTab.type && makeTab(0n, x).type().maximum !== x) throw new Error('inexact table limit '+x);
  }
  if (boundedMem.buffer.byteLength !== 131072 || boundedTab.length !== 2n) throw new Error('growth changed size');
  check('bounded memory', () => boundedMem.grow(1n), 'RangeError');
  check('bounded table', () => boundedTab.grow(1n), 'RangeError');
  check('inverted 53-bit limits', () => makeTab(2n**53n+1n, 2n**53n), 'RangeError');
  check('export mismatch', () => new WebAssembly.Instance(makeTableImportMod(2n**64n-2n), {m:{t:exportedTab}}), 'LinkError');
  for (const make of [makeMem, makeTab]) {
    check('initial > maximum', () => make(2n, 1n), 'RangeError');
    for (const v of [1, Object(1), {valueOf() { return 1; }}]) {
      check('i64 initial', () => make(v), 'TypeError');
      check('i64 maximum', () => make(0n, v), 'TypeError');
      check('i64 grow', () => make(0n).grow(v), 'TypeError');
      check('i64 get', () => jsTab.get(v), 'TypeError');
      check('i64 set', () => jsTab.set(v, 0), 'TypeError');
    }
    for (const v of ['1', Object(1n), {valueOf() { return 1n; }}]) {
      const obj = make(v, 2n);
      if (obj.grow(v) !== 1n) throw new Error('i64 conversion');
      jsTab.set(v, 42);
      if (jsTab.get(v) !== 42) throw new Error('table64 index conversion');
    }
  }
  for (const C of [WebAssembly.Memory, WebAssembly.Table]) {
    const make = (initial, maximum) => new C({element:'externref', initial, maximum});
    const obj = make(1, 2);
    for (const v of [1n, Object(1n), {valueOf() { return 1n; }}]) {
      check('i32 initial', () => make(v), 'TypeError');
      check('i32 maximum', () => make(0, v), 'TypeError');
      check('i32 grow', () => obj.grow(v), 'TypeError');
      if (C === WebAssembly.Table) {
        check('i32 get', () => obj.get(v), 'TypeError');
        check('i32 set', () => obj.set(v, 0), 'TypeError');
      }
    }
    if (obj.type && (obj.type().minimum !== 1 || obj.type().maximum !== 2)) throw new Error('i32 reflection');
  }
  if (!isChromiumFlag) {
    for (const obj of [boundedMem, boundedTab]) {
      if (obj.type().minimum !== 2n || obj.type().maximum !== 2n) throw new Error('i64 reflection');
    }
  }

  const wasm = {
    wasmMem: [memOver === -1n, memSizeAfterOver === 1n, memAltOk, memRecover === 1n, memSizeAfterRecover === 2n],
    wasmTab: [tabOver === -1n, tabSizeAfterOver === 1n, tabAltOk, tabRecover === 1n, tabSizeAfterRecover === 2n],
    jsMem: [jsMemGrowU64Max, jsMemGrow2p63, jsMemGrow2p48m1, jsMemSizeUnchanged, jsMemGrow1 === 1n, jsMemSizeAfterGrow],
    jsTab: [jsTabGrowU64Max, jsTabGrow2p63, jsTabLenUnchanged === 1n, jsTabGrow1 === 1n, jsTabGet1],
    linking: [link2p53p1TooBig, link2p53p1Exact, linkU64MaxTooBig, linkU64MaxExact],
    typeReflection,
    resizable: [...resizeBefore, ...resizeAfter],
  };

  return {timing, webgl, wasm};
}

// Exercise the upload bindings even when the static host has no GLES renderer.
// Record the commands at the graphics boundary. Chromium uses a live context.
function bufferContracts(source) {
  const calls = [];
  let gl = document.createElement('canvas').getContext('webgl2');
  const live = !!gl;
  if (!live) {
    if (!source) throw new Error('Chromium WebGL2 unavailable');
    const K = {};
    const bridge = {
      symbol: Symbol, detached: b => b.detached,
      graphics(id, op, args, buffer, output, start, size) {
        if (op === 'create') return 1;
        if (op === 'getError') return 0;
        let bytes = [];
        if (buffer) bytes = [...new Uint8Array(buffer, start, size)];
        calls.push([op, args, bytes]);
      },
    };
    Function('G', 'K', '$', 'tag', 'hide', 'isBuffer', source)(self, K, bridge, () => {},
      (obj, key, value) => { obj[key] = value; },
      v => v instanceof ArrayBuffer || v instanceof SharedArrayBuffer);
    K.initWebGL2();
    gl = K.createGL2({}, {w: 1, h: 1});
  }
  const t = gl.ARRAY_BUFFER, u = gl.STATIC_DRAW;
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const rejects = f => {
    try { f(); } catch (e) { if (e instanceof TypeError) return; throw e; }
    throw new Error('Expected TypeError from '+f);
  };
  const test = (ctx, ranged) => {
    const name = ranged ? 'WebGL2' : 'WebGL1';
    if (live || !ranged) ctx.bindBuffer(t, ctx.createBuffer());
    const upload = (v, size, error = 0) => {
      const before = calls.length;
      ctx.bufferData(t + 2**32, v, String(u));
      check(ctx.getError() === error, name+' upload error '+size);
      if (live || !ranged) check(ctx.getBufferParameter(t, ctx.BUFFER_SIZE) === size, name+' size '+size);
      else if (error) check(calls.length === before, 'invalid upload was sent');
      else {
        const [op, args] = calls.at(-1);
        check(op === 'bufferData' && args[0] === t && args[1] === size && args[2] === u, 'upload command '+size);
      }
    };
    for (const v of [0, NaN, Infinity, -Infinity, 2**64]) upload(v, 0);
    for (const v of ['16', {valueOf() { return 16; }}]) upload(v, 16);
    for (const v of [null, undefined, -1]) upload(v, 16, ctx.INVALID_VALUE);
    for (const v of [16n, Symbol(), {valueOf() { return 16n; }}]) {
      rejects(() => ctx.bufferData(t, v, u));
      rejects(() => ctx.bufferData(v, 8, u));
      rejects(() => ctx.bufferData(t, 8, v));
      rejects(() => ctx.bufferSubData(v, 0, new Uint8Array(1)));
      rejects(() => ctx.bufferSubData(t, v, new Uint8Array(1)));
    }
    for (const v of [null, undefined, 0, -1, NaN, Infinity, -Infinity, '16', {}, 16n, Symbol()])
      rejects(() => ctx.bufferSubData(t, 0, v));
    const a = new Uint8Array([0,1,2,3,4,5]);
    const b = new ArrayBuffer(4), dv = new DataView(b), ta = new Uint8Array(b);
    b.transfer();
    for (const [v, n] of [[a.buffer,6], [new SharedArrayBuffer(8),8], [a.subarray(1,4),3],
        [new DataView(a.buffer,2,2),2], [b,0], [dv,0], [ta,0]]) {
      upload(v,n);
      ctx.bufferSubData(String(t), Infinity, v);
      check(ctx.getError() === 0, name+' subdata '+n);
    }
    if (!ranged) {
      ctx.bufferData(t, a, u, 1n);
      ctx.bufferSubData(t, 0, a, 1n);
      check(ctx.getError() === 0 && ctx.getBufferParameter(t, ctx.BUFFER_SIZE) === 6, 'extra WebGL1 args');
    }
  };
  test(document.createElement('canvas').getContext('webgl'), false);
  test(gl, true);
  const a = new Uint16Array([0,11,22,33,44,55]).subarray(1);
  for (const v of [null, undefined, 16, a.buffer, new SharedArrayBuffer(4)]) {
    rejects(() => gl.bufferData(t, v, u, 0));
    rejects(() => gl.bufferSubData(t, 0, v, 0));
  }
  for (const v of [0n, Symbol()]) {
    rejects(() => gl.bufferData(t, a, u, v));
    rejects(() => gl.bufferSubData(t, 0, a, 0, v));
  }
  for (const off of [-1, 2**32, a.length + 1]) {
    gl.bufferData(t, a, u, off);
    check(gl.getError() === gl.INVALID_VALUE, 'srcOffset '+off);
  }
  gl.bufferData(t, a, u, 1, '0');
  gl.bufferSubData(t, 2, a, 3, 2);
  check(gl.getError() === 0, 'ranged uploads');
  if (live) {
    const out = new Uint16Array(4);
    gl.getBufferSubData(t, 0, out);
    check(String(out) === '22,44,55,55', 'WebGL2 readback');
  } else {
    const [data, sub] = calls.slice(-2);
    check(String(data) === 'bufferData,34962,8,35044,22,0,33,0,44,0,55,0', 'source bytes '+data);
    check(String(sub) === 'bufferSubData,34962,2,44,0,55,0', 'subdata bytes '+sub);
  }
  return live;
}

const server = createServer((req, res) => {
  if (req.url === '/worker.js') {
    res.writeHead(200, {'content-type': 'text/javascript', 'cross-origin-embedder-policy': 'require-corp'});
    res.end(`onmessage = e => { try { postMessage((${runContracts})(true, e.data)); } catch (err) { postMessage({error: String(err)}); } };`);
    return;
  }
  res.writeHead(200, {'content-type': 'text/html', 'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp'});
  res.end('<!doctype html><title>502 controls</title>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');

let host, exited, browser;
if (isChromium) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}

try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  let bindings = '';
  if (!isChromium) bindings = ['9-webgl.js','9-webgl2.js'].map(file =>
    readFileSync(new URL('../src/web/'+file, import.meta.url), 'utf8')).join('\n');
  const live = await page.evaluate(bufferContracts, bindings);
  console.log('WebGL2 uploads', live ? 'live' : 'binding commands only');
  if (!isChromium) {
    const session = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      const t = new WebAssembly.Table({address:'i64', element:'externref', initial:1n, maximum:2n**64n-1n});
      const m = new WebAssembly.Memory({address:'i64', initial:0n, maximum:2n**48n});
      t.set(0n, t.type().maximum);
      self.checkLimits = () => t.get(0n) === 2n**64n-1n && t.type().maximum === t.get(0n)
        && m.type().maximum === 2n**48n && m.grow(1n) === 0n;
    });
    await session.send('HeapProfiler.collectGarbage');
    assert.equal(await page.evaluate(() => self.checkLimits()), true, 'limits and externref after GC');
    await session.detach();
  }
  const windowRes = await page.evaluate(({fn, ch}) => eval(`(${fn})`)(false, ch), {fn: runContracts.toString(), ch: isChromium});
  const workerRes = await page.evaluate(ch => new Promise((resolve, reject) => {
    const w = new Worker('/worker.js');
    w.onmessage = e => { w.terminate(); resolve(e.data); };
    w.onerror = e => { w.terminate(); reject(new Error(e.message)); };
    w.postMessage(ch);
  }), isChromium);

  for (const [scope, res] of [['window', windowRes], ['worker', workerRes]]) {
    assert.equal(res.error, undefined, `${scope} worker error: ${res.error}`);
    const isWorker = scope === 'worker';

    assert.equal(res.timing.replaceable, true, `${scope} performance replaceable`);
    assert.deepEqual(res.timing.clock, [true, true, true], `${scope} clock`);
    assert.deepEqual(res.timing.jsonKeys, isWorker ? ['timeOrigin'] : ['navigation', 'timeOrigin', 'timing'], `${scope} toJSON`);
    assert.deepEqual(res.timing.noWorklet, [false, false], `${scope} no AudioWorklet/WorkletPerformance`);
    assert.deepEqual(res.timing.navExposed, isWorker ? [false, false, false, false] : [true, true, true, true], `${scope} nav interfaces`);
    assert.deepEqual(res.timing.protoNav, isWorker ? [false, false] : [true, true], `${scope} Performance.prototype nav`);
    assert.deepEqual(res.timing.receiver, ['TypeError', 'TypeError'], `${scope} performance receiver`);
    if (!isWorker) {
      assert.deepEqual(res.timing.windowNav, [true, true, true, true, true, 'TypeError', 'TypeError'], 'window nav timing');
    }

    assert.deepEqual(res.webgl.exposed, ['function', 'function', 'function', 'function'], `${scope} WebGL exposed`);
    assert.deepEqual(res.webgl.arities, {
      gl1BufferData: 3, gl2BufferData: 3, gl1BufferSubData: 3, gl2BufferSubData: 3,
      gl1TexImage2D: 6, gl2TexImage2D: 6, gl2TexImage3D: 10, gl2TexSubImage3D: 11,
      gl1ReadPixels: 7, gl2ReadPixels: 7,
    }, `${scope} WebGL arities`);
    assert.deepEqual(res.webgl.receivers, ['TypeError', 'TypeError', 'TypeError', 'TypeError', 'TypeError'], `${scope} WebGL receivers`);
    assert.deepEqual(res.webgl.tooFewArgs, ['TypeError'], `${scope} WebGL tooFewArgs`);
    if (!isChromium) {
      assert.deepEqual(res.webgl.label, [true, 'TypeError', 'TypeError'], `${scope} WebGLObject.label`);
    }
    if (!isWorker) {
      assert.deepEqual(res.webgl.runtime, {
        onNull: [1281, 0],
        onNum: [0, 16],
        onStr: [0, 24],
        onValueOf: [0, 20],
        onBool: [0, 1],
        onNaN: [0, 0],
        onInf: [0, 0],
        onNInf: [0, 0],
        onPlainObj: [0, 0],
        onStrEnum: [0, 8],
        onNeg: [1281, 8],
        onUndef: [1281, 8],
        onBigInt: 'TypeError',
        onShortArgs: 'TypeError',
        onSubarray: [0, 2],
        onAB: [0, 12],
        onDV: [0, 4],
        subNull: 'TypeError',
        subUndef: 'TypeError',
        cs0: ['srgb', 'srgb'],
        cs1: 'display-p3',
        pixel: [0, 255, 0, 255],
      }, 'window WebGL runtime overloads');
    }

    assert.deepEqual(res.wasm.wasmMem, [true, true, true, true, true], `${scope} wasm memory64 grow`);
    assert.deepEqual(res.wasm.wasmTab, [true, true, true, true, true], `${scope} wasm table64 grow`);
    assert.deepEqual(res.wasm.jsMem, ['RangeError', 'RangeError', 'RangeError', 65536, true, 131072], `${scope} JS memory64 grow`);
    assert.deepEqual(res.wasm.jsTab, ['RangeError', 'RangeError', true, true, 'ok'], `${scope} JS table64 grow`);
    assert.deepEqual(res.wasm.linking, ['LinkError', null, 'LinkError', null], `${scope} table64 u64 linking`);
    if (!isChromium) {
      assert.deepEqual(res.wasm.typeReflection, [true, true, true, true], `${scope} table64 u64 type()`);
    }
    assert.deepEqual(res.wasm.resizable, [true, 65536, 131072, 131072, true], `${scope} memory64 resizable`);
  }
  console.log(`PASS timing-webgl-memory64 (${isChromium ? 'chromium' : process.env.KS_HOST ? 'native' : 'node'})`);
} finally {
  await browser?.close().catch(() => {});
  if (host && host.exitCode === null) {
    host.kill('SIGTERM');
    await Promise.race([exited, delay(3000)]);
    if (host.exitCode === null) { host.kill('SIGKILL'); await exited; }
  }
  server.close();
}
