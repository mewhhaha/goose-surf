// Independent regression controls for #502 (timing IDL, WebGL overloads, and
// WebAssembly memory64/table64 64-bit address precision and growth bounds).
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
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

  const badLimits = [
    tryErr(() => new WebAssembly.Table({address: 'i64', element: 'externref', initial: 9007199254740993n, maximum: 9007199254740992n})),
    tryErr(() => new WebAssembly.Memory({address: 'i64', initial: -1n})),
    tryErr(() => new WebAssembly.Memory({address: 'i64', initial: 18446744073709551616n})),
    tryErr(() => new WebAssembly.Memory({address: 'i64', initial: 1})),
    tryErr(() => new WebAssembly.Memory({address: 'i32', initial: 1n})),
    tryErr(() => jsMem.grow(-1n)),
    tryErr(() => jsMem.grow(18446744073709551616n)),
    tryErr(() => jsTab.grow(-1n)),
    tryErr(() => jsTab.grow(18446744073709551616n)),
    tryErr(() => jsTab.get(18446744073709551615n)),
    tryErr(() => jsTab.set(18446744073709551615n, null)),
  ];

  const wasm = {
    wasmMem: [memOver === -1n, memSizeAfterOver === 1n, memAltOk, memRecover === 1n, memSizeAfterRecover === 2n],
    wasmTab: [tabOver === -1n, tabSizeAfterOver === 1n, tabAltOk, tabRecover === 1n, tabSizeAfterRecover === 2n],
    jsMem: [jsMemGrowU64Max, jsMemGrow2p63, jsMemGrow2p48m1, jsMemSizeUnchanged, jsMemGrow1 === 1n, jsMemSizeAfterGrow],
    jsTab: [jsTabGrowU64Max, jsTabGrow2p63, jsTabLenUnchanged === 1n, jsTabGrow1 === 1n, jsTabGet1],
    linking: [link2p53p1TooBig, link2p53p1Exact, linkU64MaxTooBig, linkU64MaxExact],
    typeReflection,
    resizable: [...resizeBefore, ...resizeAfter],
    badLimits,
  };

  return {timing, webgl, wasm};
}

const server = createServer((req, res) => {
  if (req.url === '/worker.js') {
    res.writeHead(200, {'content-type': 'text/javascript'});
    res.end(`onmessage = e => { try { postMessage((${runContracts})(true, e.data)); } catch (err) { postMessage({error: String(err)}); } };`);
    return;
  }
  res.writeHead(200, {'content-type': 'text/html'});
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
    assert.deepEqual(res.wasm.badLimits, [
      'RangeError', 'TypeError', 'TypeError', 'TypeError', 'TypeError',
      'TypeError', 'TypeError', 'TypeError', 'TypeError', 'RangeError', 'RangeError',
    ], `${scope} memory64/table64 invalid limits`);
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
