// Differential tests for block-env OSR and served scan/reduce/collection ops
// in a page: compare cold/interpreted vs compiled/OSR results and Node's results,
// including live/static NodeLists, DOM mutations, overflow, NaN, -0, holes,
// getters, resizing, GC, and RETIRED_FRAME_LIMIT pause/resume during a block loop.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// Part 1: pure JS differential suite (exact match with Node + cold vs hot).
const pureSource = ['prelude', 'osr-block-scan'].map(n => readFileSync(`fixtures/js/${n}.js`, 'utf8')).join('\n');

// Part 2: interpreted (small n, cold Function) vs OSR/compiled (large n) + pause/GC.
const osrDiff = String.raw`(() => {
  const show = v => Object.is(v, -0) ? '-0' : String(v);
  // Compare fresh uncompiled single-call invocation against OSR-compiled invocation.
  const makeBlockLoop = () => new Function('n', 'seed', 'arr',
    'function helper(x) { return (x * 3) ^ 7; }\n' +
    'let total = seed;\n' +
    'for (let i = 0; i < n; i++) {\n' +
    '  const k = i & 15;\n' +
    '  let sub = helper(k);\n' +
    '  for (let j = 0; j < 2; j++) {\n' +
    '    const v = arr[(i + j) % arr.length];\n' +
    '    total += typeof v === "number" ? v + sub : sub;\n' +
    '  }\n' +
    '}\n' +
    'return total;');
  const arr = [1, -0, 2, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const ref = (n, seed) => {
    let total = seed;
    for (let i = 0; i < n; i++) {
      const sub = ((i & 15) * 3) ^ 7;
      for (let j = 0; j < 2; j++) total += arr[(i + j) % arr.length] + sub;
    }
    return total;
  };
  const out = [];
  for (const [n, seed] of [[5, 0], [500, 0], [500, -0], [500, 2147483640], [500, NaN]]) {
    const got = makeBlockLoop()(n, seed, arr);
    const want = ref(n, seed);
    if (show(got) !== show(want)) throw Error('OSR mismatch for ' + n + ',' + seed + ': ' + got + ' != ' + want);
    out.push(show(got));
  }

  // Trigger RETIRED_FRAME_LIMIT (>= 524,288 retired frames) + GC inside a nested block-env OSR loop.
  function tiny(x) { return x + 1; }
  function pauseTest() {
    function inner(x) { return tiny(x); }
    let sum = 0;
    const kept = {tag: 42};
    for (let i = 0; i < 600000; i++) {
      const base = i & 7;
      sum += inner(base);
      if ((i & 8191) === 0) {
        const tmp = [i, kept, {v: base}];
        sum += tmp[1].tag + tmp[2].v;
      }
    }
    return [sum, kept.tag];
  }
  out.push(pauseTest());
  return out;
})()`;

// Part 3: Live NodeList (OC_PROXY) and static NodeList (OC_ARGUMENTS d=1) served loops.
const domDiff = String.raw`(() => {
  const main = document.querySelector('main');
  const fixed = main.querySelectorAll('b');
  const live = main.childNodes;
  function find(nodes, target) {
    for (let i = 0; i < nodes.length; i++) if (nodes[i] === target) return i;
    return -1;
  }
  // Cold call before OSR/compilation.
  const coldA = find(fixed, fixed[17]);
  const coldB = find(live, fixed[17]);
  // Hot block-env OSR loop mixing static NodeList, live NodeList, and DOM mutations.
  let moves = 0, sum = 0;
  for (let i = 0; i < 600; i++) {
    if (i % 50 === 0) { main.appendChild(main.firstChild); moves++; }
    const idx = (i * 19) % 100;
    const target = fixed[idx];
    const a = find(fixed, target);
    const b = find(live, target);
    const expectedB = (idx + 100 - moves) % 100;
    if (a !== idx || b !== expectedB) throw Error('Collection mismatch at ' + i + ': ' + a + ',' + b);
    sum += a + b;
  }
  // Missing node returns -1.
  const stray = document.createElement('b');
  const missFixed = find(fixed, stray);
  const missLive = find(live, stray);
  // Own property getter on static NodeList must not be bypassed by served GET_ELEM.
  const custom = main.querySelectorAll('b');
  let customGets = 0;
  Object.defineProperty(custom, 5, {get() { customGets++; return stray; }, configurable: true});
  function readAt(list, k) {
    let r;
    for (let i = 0; i < 80; i++) r = list[k];
    return r;
  }
  const gotPlain = readAt(fixed, 5) === fixed[5];
  const gotCustom = readAt(custom, 5) === stray;
  // Replacing NodeList.prototype.length getter must be observed (not bypassed by scan_items).
  const origDesc = Object.getOwnPropertyDescriptor(NodeList.prototype, 'length');
  Object.defineProperty(NodeList.prototype, 'length', {get() { return 3; }, configurable: true});
  const shortFixed = find(fixed, fixed[10]);
  const shortLive = find(live, live[10]);
  Object.defineProperty(NodeList.prototype, 'length', origDesc);
  const restored = find(fixed, fixed[10]);
  return [coldA, coldB, moves, sum, missFixed, missLive, gotPlain, gotCustom, customGets, shortFixed, shortLive, restored];
})()`;

try {
  const expectedPure = [];
  runInNewContext(pureSource, {console: {log: line => expectedPure.push(line)}});
  const expectedOsr = JSON.parse(JSON.stringify(runInNewContext(osrDiff)));

  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();

  const gotPure = await page.evaluate(code => {
    const lines = [];
    Function('console', code)({log: line => lines.push(line)});
    return lines;
  }, pureSource);
  assert.deepEqual(gotPure, expectedPure);

  const gotOsr = await page.evaluate(osrDiff);
  assert.deepEqual(gotOsr, expectedOsr);

  await page.setContent('<!doctype html><main>' + '<b></b>'.repeat(100) + '</main>');
  const gotDom = await page.evaluate(domDiff);
  assert.equal(gotDom[0], 17);
  assert.equal(gotDom[1], 17);
  assert.equal(gotDom[2], 12);
  assert.equal(gotDom[4], -1);
  assert.equal(gotDom[5], -1);
  assert.equal(gotDom[6], true);
  assert.equal(gotDom[7], true);
  assert.equal(gotDom[8], 80);
  assert.equal(gotDom[9], -1);
  assert.equal(gotDom[10], -1);
  assert.equal(gotDom[11], 10);

  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
