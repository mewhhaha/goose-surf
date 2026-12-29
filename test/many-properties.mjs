// An object finds its properties in a list or, when there are many, in an
// index, and remembers which keys it can't have. None of that may show, and
// an object with many properties must not cost far more for each of them.
// KS_HOST names a native host; without it the Node host runs.
// --chromium checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
let host, browser;

// Random programs against a model: a list of [key, value] in order of creation.
function compare() {
  let seed = 4321;
  const random = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; };
  const symbols = Array.from({length: 40}, (_, i) => Symbol(i));
  const whole = k => typeof k === 'string' && /^\d+$/.test(k);
  const show = keys => keys.map(String).join();
  for (let round = 0; round < 400; round++) {
    const span = [6, 24, 30, 70, 150][random(5)];
    const key = () => random(8) ? 'key' + random(span) : random(2) ? symbols[random(40)] : String(random(40));
    // Properties of the prototype have larger values, and some keys in common.
    const above = {}, parent = [];
    for (let i = random(60); i--;) { const k = key(); if (!parent.some(e => e[0] === k)) parent.push([k, 1e6 + i]); above[k] = parent.find(e => e[0] === k)[1]; }
    const names = [...new Set(Array.from({length: random(span + 20)}, () => 'key' + random(span)))];
    let model = names.map((k, i) => [k, i]);
    let object = Function(`return {${names.map((k, i) => `${k}: ${i}`)}}`)();
    Object.setPrototypeOf(object, above);
    const find = k => model.find(e => e[0] === k);
    for (let step = 0; step < 60; step++) {
      const k = key(), own = find(k);
      switch (random(9)) {
        case 0: case 1: case 2: object[k] = step; if (own) own[1] = step; else model.push([k, step]); break;
        case 3: case 4: if (!delete object[k]) return `round ${round}: delete`; model = model.filter(e => e !== own); break;
        case 5: { const get = random(2) ? {get: () => step} : {value: step, writable: true};
          Object.defineProperty(object, k, {...get, configurable: true, enumerable: true});
          if (get.get) { delete object[k]; Object.defineProperty(object, k, {value: step, writable: true, configurable: true, enumerable: true}); model = model.filter(e => e !== own); model.push([k, step]); }
          else if (own) own[1] = step; else model.push([k, step]);
          break; }
        case 6: { const e = parent.find(e => e[0] === k); above[k] = 2e6 + step; if (e) e[1] = 2e6 + step; else parent.push([k, 2e6 + step]); break; }
        case 7: delete above[k]; if (parent.some(e => e[0] === k)) parent.splice(parent.findIndex(e => e[0] === k), 1); break;
        case 8: if (!random(4)) { object = Object.setPrototypeOf({...object}, above); model = order(model); } break;
      }
      const seen = find(k), up = parent.find(e => e[0] === k), through = new Proxy(object, {});
      if (object[k] !== (seen ?? up)?.[1] || through[k] !== object[k]) return `round ${round}: value of ${String(k)}`;
      if (Object.hasOwn(object, k) !== !!seen || k in object !== !!(seen ?? up) || Object.hasOwn(through, k) !== !!seen) return `round ${round}: presence of ${String(k)}`;
      if (!random(40)) for (let i = 0; i < 3000; i++) if ({i, a: {i}}.a.i !== i) throw Error();
    }
    const want = order(model);
    if (show(Reflect.ownKeys(object)) !== show(want.map(e => e[0]))) return `round ${round}: ${show(Reflect.ownKeys(object))} for ${show(want.map(e => e[0]))}`;
    if (want.some(([k, v]) => object[k] !== v)) return `round ${round}: values`;
  }
  function order(list) {
    const names = list.filter(e => typeof e[0] === 'string');
    return [...names.filter(e => whole(e[0])).sort((a, b) => a[0] - b[0]), ...names.filter(e => !whole(e[0])), ...list.filter(e => typeof e[0] === 'symbol')];
  }
  return 'ok';
}

// A frame makes its own copies of the built-in objects when they are first
// used, and looks for a property before it has copied any.
function frames() {
  const wrong = [];
  const known = {Object: ['keys', 'assign', 'entries'], Array: ['from', 'isArray', 'of'], Math: ['max', 'floor', 'hypot'], Reflect: ['has', 'get'],
    'Array.prototype': ['map', 'push', 'concat', 'flat'], 'String.prototype': ['at', 'trim', 'padEnd'], 'Object.prototype': ['toString', 'hasOwnProperty'],
    'Element.prototype': ['matches', 'closest', 'getAttribute'], 'Document.prototype': ['createElement', 'querySelector'], 'EventTarget.prototype': ['addEventListener', 'dispatchEvent']};
  for (let round = 0; round < 3; round++) {
    const frame = document.body.appendChild(document.createElement('iframe'));
    for (const [path, names] of Object.entries(known)) {
      const it = path.split('.').reduce((o, k) => o[k], frame.contentWindow);
      for (const k of names) if (!(k in it) || typeof it[k] !== 'function' || !Object.hasOwn(it, k)) wrong.push(`${path} ${k}`);
      if ('missing' in it || it.missing !== undefined) wrong.push(`${path} missing`);
      for (const k of Reflect.ownKeys(it)) if (!Object.hasOwn(it, k)) wrong.push(`${path} ${String(k)}`);
      it.added = 1;
      if (it.added !== 1 || !Object.hasOwn(it, 'added') || !delete it.added || 'added' in it) wrong.push(`${path} added`);
      delete it[names[0]];
      if (Object.hasOwn(it, names[0]) || !Object.hasOwn(it, names[1])) wrong.push(`${path} deleted`);
    }
    frame.remove();
  }
  return wrong.join() || 'ok';
}

// Each property of a literal with 40 of them once took two to three times as
// long as one of a literal with 20: it went into the index as well.
function grow() {
  const make = n => Function('i', `return {${Array.from({length: n}, (_, k) => `part${n}and${k}: i`)}}`);
  const few = make(20), many = make(40), best = [1e9, 1e9];
  for (let round = 0; round < 5; round++) {
    const kept = [], start = performance.now();
    for (let i = 0; i < 20000; i++) kept.push(few(i));
    const middle = performance.now();
    for (let i = 0; i < 10000; i++) kept.push(many(i));
    best[0] = Math.min(best[0], middle - start);
    best[1] = Math.min(best[1], performance.now() - middle);
  }
  return best[1] / best[0];
}

try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  assert.equal(await page.evaluate(compare), 'ok');
  assert.equal(await page.evaluate(frames), 'ok');
  const ratios = [];
  while (!reference && ratios.length < 3 && !(ratios.at(-1) < 1.4)) ratios.push(await page.evaluate(grow));
  assert.ok(reference || ratios.at(-1) < 1.4, `properties of large literals cost ${ratios.map(r => r.toFixed(1))} times as much`);
  console.log('ok many properties');
} finally {
  if (reference) await browser?.close();
  host?.kill();
}
process.exit();
