// Text that would be too long must throw a RangeError, and the page must go on after it.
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

// Each is given a, a string of 2^20 units, and asks for far more than the longest string.
const tooLong = {
  'replaceAll of nothing': a => a.replaceAll('', a),
  'replaceAll of a unit': a => a.replaceAll('a', a),
  'replaceAll with a function': a => a.replaceAll('a', () => a),
  'replaceAll with what is around': a => a.replaceAll('a', "$`$'"),
  'replace once': a => a.replace('a', "$'".repeat(2000)),
  'replace by pattern': a => a.replace(/a/g, a),
  'replace by pattern of two letters': a => 'ab'.repeat(2 ** 19).replace(/ab/g, a),
  'replace by pattern in any case': a => 'ab'.repeat(2 ** 19).replace(/AB/gi, a),
  'replace by a class': a => 'ab '.repeat(2 ** 19).replace(/[a-z]+/g, a),
  'replace nothing with itself': () => { let s = 'a1b,2'; for (let i = 0; i < 5; i++) s = s.replaceAll('', s); return s; },
  'replace by pattern with a function': a => a.replace(/a/g, () => a),
  'replace by pattern with the match': a => a.replace(/a+/, '$&'.repeat(2000)),
  'replace by pattern with a group': a => a.replace(/(?<x>a+)/, '$<x>'.repeat(2000)),
  'replace by a subclass': a => a.slice(0, 2000).replace(new (class extends RegExp {})('a', 'g'), a),
  'add': a => { let s = a; for (;;) s += s; },
  'add at the end': a => { let s = a; for (;;) s += a; },
  'add at the front': a => { let s = a; for (;;) s = a + s; },
  'add three': a => { let s = a; for (;;) s = s + s + ''; },
  'add a number': a => { let s = a; for (;;) s = 1 + s + s; },
  'template': a => { let s = a; for (;;) s = `x${s}y${s}z`; },
  'add in a warm function': a => {
    const add = (x, y) => x + y;
    for (let i = 0; i < 5000; i++) add('a', 'b');
    let s = a;
    for (;;) s = add(s, s);
  },
  'add to a property': a => { const o = {s: a}; for (;;) o.s += o.s; },
  'concat': a => a.concat(...Array(2000).fill(a)),
  'String.raw': a => String.raw({raw: Array(2000).fill(a)}),
  'padEnd': a => a.padEnd(2 ** 40, 'ab'),
  'join': a => Array(1 << 20).fill(a).join(''),
  'join of holes': a => Array(1 << 20).join(a),
  'join of numbers': a => Array(2000).fill(1).join(a),
  'join of arrays': a => Array(2000).fill([a, 1]).join(),
  'join of bytes': a => new Uint8Array(2000).join(a),
  'text of an array': a => Array(2000).fill(a) + '',
  'text of a tag': a => { const o = {[Symbol.toStringTag]: a.repeat(190)}; return `${o}${o}${o}`; },
  'stringify': a => JSON.stringify(Array(1 << 20).fill(a)),
  'stringify with an indent': a => JSON.stringify(Array(1 << 20).fill(a), null, 2),
  'stringify with a function': a => JSON.stringify(Array(2000).fill(0), (key, value) => key === '' ? value : a),
  'stringify with toJSON': a => JSON.stringify(Array(2000).fill({toJSON: () => a})),
  'stringify keys': a => JSON.stringify(Array(2000).fill({[a]: 1})),
  'encodeURIComponent': () => encodeURIComponent('\u20ac'.repeat(9e7)),
  'escape': () => escape('\u20ac'.repeat(1e8)),
  'btoa': a => { let s = a.repeat(100); for (;;) s = btoa(s); },
  'decoded bytes': () => new TextDecoder().decode(new Uint8Array(6e8)),
  'textContent': a => { const p = document.createElement('p'); for (let i = 0; i < 2000; i++) p.append(a); return p.textContent; },
  'innerHTML': a => { const p = document.createElement('p'); for (let i = 0; i < 2000; i++) p.append(a); return p.innerHTML; },
  'appendData': a => { const t = new Text(a); for (;;) t.appendData(t.data); },
};
// What fits has to go on working.
const fits = {
  'add': [a => { let s = a; for (let i = 1; i < 400; i++) s += a; return s; }, 400 * 2 ** 20],
  'double': [a => { let s = a; for (let i = 0; i < 8; i++) s += s; return s; }, 2 ** 28],
  'join': [a => Array(400).fill(a).join(''), 400 * 2 ** 20],
  'replaceAll': [a => ('b'.repeat(200) + 'c').replaceAll('b', a), 200 * 2 ** 20 + 1],
  'stringify': [a => JSON.stringify(Array(400).fill(a)), 400 * (2 ** 20 + 3) + 1],
};
// Of what a script has let go only the memory counts that is still in use.
const letGo = {
  'replaceAll': [a => { let s; for (let i = 0; i < 40; i++) s = ('b'.repeat(40) + i).replaceAll('b', a); return s; }, 40 * 2 ** 20 + 2],
  'add': [a => { const s = a.repeat(40); let n = 0; for (let i = 0; i < 40; i++) n += (i + s).length; return {length: n}; }, 40 * 40 * 2 ** 20 + 70],
  'double': [a => { let n = 0; for (let i = 0; i < 20; i++) { let s = a; while (s.length < 2 ** 26) s += s; n += s.length; } return {length: n}; }, 20 * 2 ** 26],
  'map': [a => { const s = a.repeat(40); return {length: Array.from({length: 40}, (_, i) => (i + s).length).length}; }, 40],
};
// A page that has caught the error is as good as before.
function after() {
  document.body.textContent = '';
  let s = '';
  for (let i = 0; i < 1000; i++) s += i;
  const p = document.createElement('p');
  p.textContent = s.replace(/9/g, '<$&>');
  document.body.append(p);
  return [s.length, p.innerHTML.length, JSON.stringify([s]).length, [1, 2].join('-'), document.body.textContent.replaceAll('<9>', '9') === s];
}
const catches = `(call => {
  try { return call('a'.repeat(2 ** 20)).length; } catch (error) { return error.name + ': ' + error.message; }
})`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const wrong = [];
  let page = null;
  const check = async (name, call, wanted) => {
    page ??= await browser.newPage();
    try {
      assert.deepEqual(await page.evaluate(`${catches}(${call})`), wanted);
      assert.deepEqual(await page.evaluate(after), [2890, 5290, 2894, '1-2', true]);
    } catch (error) {
      wrong.push(`${name}: ${error.message.replace(/\s+/g, ' ').slice(0, 200)}`);
      page = null;
    }
  };
  for (const [name, call] of Object.entries(tooLong)) await check(name, call, 'RangeError: Invalid string length');
  for (const [name, [call, length]] of Object.entries(fits)) await check(`${name} of what fits`, call, length);
  for (const [name, [call, length]] of Object.entries(letGo)) await check(`${name} of what was let go`, call, length);
  // Again and again in one function, with what is caught still in use.
  await check('caught in a loop', () => {
    let s = 'ab', n = 0;
    for (let i = 0; i < 90; i++) { try { s += s; } catch (error) { n += error instanceof RangeError; s = s.slice(0, 2); } }
    return {length: [s.slice(0, 2), n > 1].join()};
  }, 'ab,true');
  // The memory past the text goes back with each error. The last unit is not a part of that.
  await check('the end of the text', () => {
    for (let i = 0; i < 5000; i++) {
      const s = `${i}: the text ends with )`, bytes = new Uint8Array(i % 9 + 1).fill(7), list = [i, s];
      try { s.padEnd(2 ** 40); } catch {}
      if (s.at(-1) !== ')' || bytes.at(-1) !== 7 || list.at(-1) !== s) return {length: `lost at ${i}`};
    }
    return {length: 'all there'};
  }, 'all there');
  assert.deepEqual(wrong, []);
  console.log('ok long strings');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
