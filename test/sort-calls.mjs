// A sort must ask its comparison function what Node asks it, and give the same order whatever it answers.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// These run in Node and in the page. Each returns one line for each case.
function orders() {
  let seed = 5;
  const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, Math.floor(seed / 0x80000000 * n));
  const hash = list => list.reduce((h, x) => (h * 31 + x) | 0, 7);
  const answers = [
    d => d, d => d < 0 ? -1 : 1, d => d > 0 ? 1 : -1, d => d > 0, d => d < 0, () => random(3) - 1, () => 1, () => -1,
    d => d < 0 ? -1 : 0, () => NaN, d => String(-d), () => {}, d => ({valueOf: () => d}),
  ];
  const lines = [];
  for (let k = 0; k < 700; k++) {
    const length = random(k % 50 ? [5, 40, 150, 700][k % 4] : 3000), range = [2, 10, 100, 1e6][random(4)], kind = random(6);
    const items = Array.from({length}, (_, i) => ({i, key: [random(range), i, -i, i % 64 < 40 ? i : random(length), i * 7 % range, (i >> 2) + random(3)][kind]}));
    if (!random(5) && length) items[random(length)] = undefined;
    if (!random(8) && length > 3) delete items[random(length)];
    const calls = [], answer = answers[k % answers.length], stop = random(15) ? Infinity : random(200);
    const compare = (a, b) => {
      calls.push(a.i * 5 + b.i);
      if (calls.length > stop) throw Error('stopped');
      return answer(a.key - b.key);
    };
    let result;
    try {
      const sorted = (random(2) ? items.sort(compare) : items.toSorted(compare)).map(x => x ? x.i : -1);
      result = `${sorted.slice(0, 20)} ${hash(sorted)} ${Object.keys(sorted).length}`;
    } catch (error) { result = error.message + Object.keys(items).length; }
    lines.push(`${answer} ${length} items, ${calls.length} calls ${hash(calls)}: ${result}`);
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

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  for (const cases of [orders, strings]) {
    const got = await page.evaluate(cases), want = cases();
    const wrong = want.flatMap((expected, i) => got[i] === expected ? [] : [`${expected}\n  not ${got[i]}`]);
    assert.equal(wrong.length, 0, `${cases.name}: ${wrong.length} of ${want.length} differ\n${wrong.slice(0, 5).join('\n')}`);
  }
  console.log('ok sort calls');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
