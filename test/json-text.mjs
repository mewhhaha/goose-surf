// JSON text and the text of numbers must be the same as in Node, whatever way they are read and written.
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
function texts() {
  let seed = 9;
  const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, Math.floor(seed / 0x80000000 * n));
  const pick = list => list[random(list.length)];
  const special = ['a', '"', '\\', '\n', '\0', '\x1f', '\ud800', '\udc00', '😀', 'é', '\u2028', '\x7f', '/', '\b', '\f', '\r', '\t', ' '];
  const names = ['id', 'name', 'x', 'y', '', 'a"b', 'k\n', '1', '01', 'é', 'x","y', 'x\\', '__proto__'];
  const words = () => {
    // The writer copies plain text at once and looks at 64 units at a time from the first special one on.
    const plain = random(3), length = pick([0, 1, 3, 8, 62, 63, 64, 65, 66, 130, 200]);
    let text = '';
    for (let i = 0; i < length; i++) text += plain ? pick('abc é中') : pick(special);
    return plain === 1 ? text.slice(0, random(length + 1)) + pick(special) + text : text;
  };
  const number = () => pick([0, -0, 1, -1, 1.5, 0.1, 1e21, 1e-7, 123456789012345.6, NaN, -Infinity, 5e-324, random(1e6) / 1000, -random(1e9) / 64, Math.sqrt(random(1e6)), 2 ** 31]);
  const value = depth => {
    const kind = random(depth > 4 ? 6 : 10);
    if (kind < 2) return number();
    if (kind < 4) return words();
    if (kind < 6) return pick([true, false, null, undefined, () => 1, Symbol('s'), new Date(0), /x/, Object(1), Object('s')]);
    if (kind > 7) return Array.from({length: random(6)}, () => value(depth + 1));
    const record = {};
    for (let i = random(6); i > 0; i--) Object.defineProperty(record, pick(names), {value: value(depth + 1), enumerable: true, configurable: true, writable: true});
    if (!random(20)) Object.defineProperty(record, 'got', {get: words, enumerable: true});
    if (!random(20)) record.toJSON = key => 'as ' + key;
    return record;
  };
  const show = v => typeof v === 'number' ? Object.is(v, -0) ? '-0' : String(v) : typeof v === 'string' ? escape(v) : Array.isArray(v) ? `[${v.map(show)}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).map(key => escape(key) + ':' + show(v[key]))}}` : String(v);
  const lines = [];
  for (let i = 0; i < 500; i++) {
    const data = value(0), text = JSON.stringify(data);
    lines.push(escape(String(text)), escape(String(JSON.stringify([data], null, 1))));
    if (text === undefined) continue;
    lines.push(show(JSON.parse(text)));
    // The names of a record guess those of the next one, so change some letters and quotes.
    const twice = JSON.stringify([data, data]);
    for (let k = 0; k < 3; k++) {
      const at = random(twice.length), changed = twice.slice(0, at) + pick(['', '"', ',', '}', '{', '[', ']', '0', '.', 'e', '-', '\\', 'u', ':', '\n', 'd', '"id":1,']) + twice.slice(at + random(3));
      try { lines.push(show(JSON.parse(changed))); } catch (error) { lines.push(error.name + ' ' + escape(changed)); }
    }
  }
  const records = Array.from({length: 40}, (_, i) => `{"id":${i},"idx":1,"i":{"id":"${i}","name\\u0031":2},"name1":3${i % 7 ? '' : ',"id":"again"'}}`).join();
  return lines.concat(show(JSON.parse(`[${records}]`)), show(JSON.parse(String.raw`[{"x\",\"y":1,"z":2},{"x","y":1}]`.replace('"x","y"', '"x\\",\\"y"'))));
}

// JSON.stringify keeps in mind that no prototype has a toJSON, and must see one that comes later.
function prototypes() {
  const lines = [], values = {record: {a: 1}, list: [1, 2], none: [], empty: {}, inside: [{b: []}], text: 's', number: 5, texts: ['u', 7], wrapped: [Object('q'), Object(4)], order: {'1a': 1, 2: 2, '01': 3}};
  const show = when => { for (const name in values) {
    let result;
    try { result = JSON.stringify(values[name]); } catch (error) { result = error.name; }
    lines.push(`${when} ${name} ${result}`);
  } };
  const ways = {
    set: p => { p.toJSON = function (key) { return typeof this + key; }; },
    hidden: p => Object.defineProperty(p, 'toJSON', {value: () => 'hidden', configurable: true}),
    getter: p => Object.defineProperty(p, 'toJSON', {get() { return () => 'got'; }, configurable: true}),
    changed: p => { p.toJSON = 1; JSON.stringify([{}]); p.toJSON = () => 'changed'; },
    swapped: p => { p.other = 1; JSON.stringify([{}]); delete p.other; p.toJSON = () => 'swapped'; },
  };
  show('before');
  for (const type of [Object, Array, String, Number]) for (const way in ways) {
    ways[way](type.prototype);
    show(`${way} on ${type.name}`);
    delete type.prototype.toJSON;
    show(`${way} off ${type.name}`);
  }
  Object.setPrototypeOf(Array.prototype, {toJSON: () => 'between'});
  show('between');
  Object.setPrototypeOf(Array.prototype, Object.prototype);
  show('after');
  lines.push(JSON.stringify([{a: 1}, {toJSON() { Object.prototype.toJSON = () => 'meanwhile'; return {b: {}}; }}, {c: 2}]));
  delete Object.prototype.toJSON;
  return lines;
}

function numbers() {
  let seed = 3;
  const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, Math.floor(seed / 0x80000000 * n));
  const lines = [];
  for (let i = 0; i < 6000; i++) {
    let text = (random(3) ? '' : '-') + random(random(2) ? 10 : 1e9);
    if (random(4)) text += '.' + (String(random(1e9)).slice(random(8)) || 5) + (random(4) ? '' : random(1e9));
    if (!random(4)) text += ['e', 'E+', 'e-'][random(3)] + random(random(2) ? 5 : 330);
    // Numbers beside a short decimal need all their digits.
    const near = JSON.parse(text) * (1 + (random(5) - 2) * 2 ** -52);
    lines.push(`${text} ${JSON.parse(text)} ${JSON.stringify([near, near / 3])} ${near}`);
  }
  for (let places = 0; places < 12; places++) for (const digit of [1, 4, 5, 9]) for (const whole of [0, 7, 99999999, 100000000]) lines.push(String(whole + digit / 10 ** places));
  return lines;
}

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  for (const cases of [texts, prototypes, numbers]) {
    const got = await page.evaluate(cases), want = cases();
    const wrong = want.flatMap((expected, i) => got[i] === expected ? [] : [`${expected}\n  not ${got[i]}`]);
    assert.equal(wrong.length, 0, `${cases.name}: ${wrong.length} of ${want.length} differ\n${wrong.slice(0, 5).join('\n')}`);
  }
  console.log('ok json text');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
