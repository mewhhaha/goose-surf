// Node 24 (V8) is the compatibility target for call order and inconsistent
// comparators. ECMAScript leaves both choices to the implementation.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

// Each case runs in both Node and Goose Surf.
function orders({start, seed, count}) {
  const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, Math.floor(seed / 0x80000000 * n));
  // Distinguish holes from undefined, including at the end of the array.
  const state = list => Array.from(list, (x, i) => !Object.hasOwn(list, i) ? 'h' : x === undefined ? 'u' : x.i).join(',');
  const answers = [
    d => d, d => d < 0 ? -1 : 1, d => d > 0 ? 1 : -1, d => d > 0, d => d < 0, () => random(3) - 1, () => 1, () => -1,
    d => d < 0 ? -1 : 0, () => NaN, d => String(-d), () => {}, d => ({valueOf: () => d}),
  ];
  const lines = [];
  for (let k = start; k < start + count; k++) {
    const length = random(k % 50 ? [5, 40, 150, 700][k % 4] : 3000), range = [2, 10, 100, 1e6][random(4)], kind = random(6);
    const items = Array.from({length}, (_, i) => ({i, key: [random(range), i, -i, i % 64 < 40 ? i : random(length), i * 7 % range, (i >> 2) + random(3)][kind]}));
    if (!random(5) && length) items[random(length)] = undefined;
    if (!random(8) && length > 3) delete items[random(length)];
    const calls = [], answer = answers[k % answers.length], stop = random(15) ? Infinity : random(200);
    const stopped = {};
    const compare = (a, b) => {
      // Two separate IDs per call. For instance (0,7) and (1,2) used to both encode as 7.
      calls.push(a.i, b.i);
      if (calls.length / 2 > stop) throw stopped;
      return answer(a.key - b.key);
    };
    const method = random(2) ? 'sort' : 'toSorted';
    let result;
    try {
      const sorted = items[method](compare);
      result = (sorted === items ? 'same ' : 'copy ') + state(sorted);
    } catch (error) {
      if (error !== stopped) throw error;
      result = 'stopped';
    }
    lines.push([method, calls.join(','), result, state(items)]);
  }
  return {seed, lines};
}

function checkOrders(got, want, start) {
  assert.equal(got.lines.length, want.lines.length);
  for (const [i, [method, trace, result, input]] of want.lines.entries()) {
    const [actualMethod, actual, output, source] = got.lines[i];
    const label = `${method} case ${start + i}`;
    assert.equal(actualMethod, method, label);
    if (actual !== trace) {
      const a = actual ? actual.split(',') : [], b = trace ? trace.split(',') : [];
      let j = 0;
      while (j < a.length && j < b.length && a[j] === b[j] && a[j + 1] === b[j + 1]) j += 2;
      assert.deepEqual(a.slice(j, j + 2), b.slice(j, j + 2), `${label}, call ${j / 2 + 1}`);
    }
    assert.equal(output, result, `${label}, result`);
    assert.equal(source, input, `${label}, receiver`);
  }
  assert.equal(got.seed, want.seed);
}

// Compare the observable operations, including side effects that survive a throw.
// The exact order of comparator and key reads within the sort is V8-specific.
function semantics() {
  const lines = [];
  const state = a => Array.from({length: a.length}, (_, i) =>
    !Object.hasOwn(a, i) ? 'h' : a[i] === undefined ? 'u' : a[i]).join(',');
  const stop = {};
  // The standalone engine must not expose the browser's localeCompare fallback.
  lines.push(`locale: ${'é'.localeCompare('e\u0301', true)} / ${['é', 'a', 'b'].sort((a, b) => a.localeCompare(b, true))}`);
  for (const method of ['sort', 'toSorted']) {
    for (const fault of ['none', 'has', 'get', 'compare', 'valueOf', 'set', 'delete']) {
      const log = [];
      const target = Object.assign(Object.create({2: 1}), {length: 6, 0: 3, 3: undefined, 5: 2});
      const receiver = new Proxy(target, {
        has(t, k) { log.push('has ' + k); if (fault === 'has' && k === '1') throw stop; return k in t; },
        get(t, k) { log.push('get ' + k); if (fault === 'get' && k === '2') throw stop; return t[k]; },
        set(t, k, v) { log.push('set ' + k + '=' + v); if (fault === 'set' && k === '1') return false; t[k] = v; return true; },
        deleteProperty(t, k) { log.push('delete ' + k); return fault !== 'delete' && delete t[k]; },
      });
      let result;
      try {
        const sorted = Array.prototype[method].call(receiver, (a, b) => {
          log.push('compare ' + a + ',' + b);
          if (fault === 'compare') throw stop;
          return {valueOf() { log.push('valueOf'); if (fault === 'valueOf') throw stop; return a - b; }};
        });
        result = sorted === receiver ? 'same' : state(sorted);
      } catch (e) { result = e === stop ? 'stop' : e.name; }
      lines.push(`${method} ${fault}: ${log.join('|')} / ${result} / ${state(target)}`);
    }
    // A key extractor must bail out without invoking getters or proxy traps.
    const reads = [];
    const items = [{k: 3}, {k: 1}, {get k() { reads.push('getter'); return 2; }},
      new Proxy({k: 0}, {get(t, k) { reads.push('proxy ' + k); return t[k]; }})];
    const original = items.slice();
    const sorted = items[method]((a, b) => a.k < b.k ? -1 : a.k > b.k ? 1 : 0);
    lines.push(`${method} keys: ${reads.join('|')} / ${sorted.map(x => original.indexOf(x))}`);

    // A comparator can invalidate the dense receiver after collection.
    const dense = [3, 2, 1], writes = [];
    let first = true;
    const result = dense[method]((x, y) => {
      if (first) {
        first = false;
        Object.defineProperty(dense, '1', {set(v) { writes.push(v); }, get() { return 8; }});
      }
      return x - y;
    });
    lines.push(`${method} setter: ${writes} / ${dense} / ${result}`);

    // A throwing conversion in the default sort must stop further conversions.
    let conversions = 0;
    const bad = {toString() { conversions++; throw stop; }};
    const values = [bad, bad, bad];
    try {
      values[method]();
      throw Error('missing conversion exception');
    } catch (e) { if (e !== stop) throw e; }
    lines.push(`${method} conversions: ${conversions}`);

    // Mutation during comparison must survive an abrupt completion, with no writeback.
    const a = [3, , 1, undefined, 2];
    let calls = 0;
    try {
      a[method](() => { calls++; a[1] = 9; delete a[0]; throw stop; });
      throw Error('missing exception');
    } catch (e) { if (e !== stop) throw e; }
    lines.push(`${method} throw: ${calls} / ${state(a)}`);
  }
  return lines;
}

function strings() {
  const names = ['b', 'a', 'B', 'é', 'e', 'a-1', 'a1', 'a 2', 'a10', '', 'Z', 'z', 'ä', 'a', 'ab', 'aB', 'Ab', '_x', '10', '9', 'ß', 'ss', 'a.b', "o'k", 'n'];
  const items = Array.from({length: 120}, (_, i) => ({i, name: names[i * 7 % names.length] + (i % 5 ? '' : names[i % 11]), size: i * 37 % 17}));
  const compares = {
    less: (a, b) => a.name < b.name ? -1 : 1, more: (a, b) => a.name > b.name ? 1 : -1, down: (a, b) => a.name < b.name ? 1 : a.name > b.name ? -1 : 0,
    three: (a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0, bool: (a, b) => a.name > b.name, zero: (a, b) => a.name >= b.name ? a.name === b.name ? 0 : 1 : -1,
    returns: function (a, b) { if (a.name < b.name) return -1; if (a.name > b.name) return 1; return 0; },
    unlike: (a, b) => a.name === b.name ? 0 : b.name > a.name ? -1 : 1, numbers: (a, b) => a.size < b.size ? -1 : a.size > b.size ? 1 : 0, turned: (b, a) => a.size > b.size ? 1 : -1,
    locale: (a, b) => a.name.localeCompare(b.name), localeDown: (a, b) => b.name.localeCompare(a.name), minus: (a, b) => -a.name.localeCompare(b.name),
    mixed: (a, b) => a.name < b.size ? -1 : 1, english: (a, b) => a.name.localeCompare(b.name, 'en'), numeric: (a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}),
  };
  const lines = [];
  const show = list => list.map(x => typeof x === 'object' && x ? x.i ?? 'none' : x).join();
  // Whole text, letters of ASCII only, and few items.
  const lists = {all: items, plain: items.filter(x => /^\w*$/.test(x.name)), few: items.slice(0, 6), one: items.slice(3, 4)};
  for (const name in compares) for (const list in lists) lines.push(`${name} ${list} ${show(lists[list].slice().sort(compares[name]))}`);
  // Items that the shortcuts must leave alone: a getter, a missing or a changing key, another type, a proxy.
  let reads = 0;
  const odd = {
    getter: {i: 900, get name() { reads++; return 'm'; }, size: 3}, missing: {i: 901}, number: {i: 902, name: 5, size: 'x'}, nan: {i: 903, name: 'q', size: NaN},
    object: {i: 904, name: {toString: () => 'c', localeCompare: () => -1}, size: {valueOf: () => 4}}, inherited: Object.create({i: 905, name: 'k', size: 6}),
    proxy: new Proxy({i: 906, name: 'k', size: 6}, {get: (o, k) => (reads++, o[k])}), nothing: undefined,
  };
  for (const name in compares) for (const kind in odd) {
    reads = 0;
    let result;
    try { result = show([...items.slice(0, 9), odd[kind], ...items.slice(9, 40)].sort(compares[name])); } catch (error) { result = error.name; }
    lines.push(`${name} with ${kind}, ${reads} reads: ${result}`);
  }
  const original = String.prototype.localeCompare;
  String.prototype.localeCompare = function (that) { return this < that ? 1 : this > that ? -1 : 0; };
  lines.push(`replaced ${show(items.slice().sort(compares.locale))}`);
  String.prototype.localeCompare = original;
  lines.push(`restored ${show(items.slice().sort(compares.locale))}`);
  const texts = items.map(x => x.name);
  for (const f of [(a, b) => a < b ? -1 : 1, (a, b) => a.localeCompare(b), (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0), undefined]) lines.push(`${f} ${texts.toSorted(f)}`);
  return lines;
}

async function check(evaluate) {
  // Bound each CDP response while preserving the original 700-case random stream.
  let seed = 5;
  const count = 25;
  for (let start = 0; start < 700; start += count) {
    const batch = {start, seed, count};
    const want = orders(batch);
    checkOrders(await evaluate(orders, batch), want, start);
    seed = want.seed;
  }
  assert.deepEqual(await evaluate(semantics), semantics());
}

// With a full build, run the same cases without CDP or the browser's Intl layer.
if (process.argv[2] === '--standalone') {
  await check((fn, arg) => {
    const input = `console.log(JSON.stringify((${fn})(${JSON.stringify(arg)})))`;
    return JSON.parse(execFileSync('out/es', [], {input, encoding: 'utf8', timeout: 10000}));
  });
  console.log('ok standalone sort calls');
  process.exit();
}

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  await check((fn, arg) => page.evaluate(fn, arg));
  assert.deepEqual(await page.evaluate(strings), strings());
  console.log('ok sort calls');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
