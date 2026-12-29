// includes and indexOf go straight through elements that are simply there. The
// answers are those of a loop, also with holes, getters, inherited elements and
// arrays that change while the start is converted. KS_HOST names a native host;
// without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const atRandom = seed => {
  const any = n => (seed = seed * 16807 % 2147483647) % n, one = l => l[any(l.length)], wrong = [];
  const object = {}, values = [0, -0, 1, 1.5, NaN, Infinity, '', 'a', 'role', 'ro' + 'le', 'rolf', '1', 'long'.repeat(40), ['long'].join().repeat(40),
    null, undefined, true, false, object, {}, Symbol.iterator, 10n, 5n];
  const includes = (l, v, from) => { for (let i = from; i < l.length; i++) if (l[i] === v || l[i] !== l[i] && v !== v) return true; return false; };
  const indexOf = (l, v, from) => { for (let i = from; i < l.length; i++) if (i in l && l[i] === v) return i; return -1; };
  for (let round = 0; round < 3000; round++) {
    let l = Array.from({length: any(16)}, () => one(values));
    const kind = any(9), value = one(values), start = any(5) - 2;
    if (kind === 0) delete l[any(16)];
    else if (kind === 1) l.length += 3;
    else if (kind === 2) l[3000] = value;
    else if (kind === 3) Object.defineProperty(l, 4, {get: () => 'a', configurable: true});
    else if (kind === 4) Object.setPrototypeOf(l, {__proto__: Array.prototype, 2: 'a', 5: 1}), delete l[2];
    else if (kind === 5) l = Object.assign({length: l.length}, l);
    else if (kind === 6) Array.prototype[1] = 'role', delete l[1];
    const from = Math.max(0, start < 0 ? l.length + start : start);
    if (Array.prototype.includes.call(l, value, start) !== includes(l, value, from)) wrong.push(`${round}, kind ${kind}: includes ${String(value)}`);
    if (Array.prototype.indexOf.call(l, value, start) !== indexOf(l, value, from)) wrong.push(`${round}, kind ${kind}: indexOf ${String(value)}`);
    delete Array.prototype[1];
  }
  const shrinks = ['a', 'b', 'c', 'd'], grows = ['a'];
  if (shrinks.includes('d', {valueOf() { shrinks.length = 2; return 0; }})) wrong.push('found what is gone');
  if (!['a', , 'b'].includes(undefined) || [, 'b'].indexOf(undefined) !== -1) wrong.push('holes');
  if (grows.includes('b', {valueOf() { grows.push('b'); return 0; }})) wrong.push('found what was added');
  return wrong.slice(0, 5);
};
const loop = () => {
  const list = Array.from({length: 300}, (_, i) => 'item ' + i), like = {...list, length: 300}, best = {};
  for (let i = 0; i < 9; i++) {
    for (const [name, l] of Object.entries({list, like})) {
      const from = performance.now();
      for (let k = 0; k < 300; k++) Array.prototype.includes.call(l, 'missing');
      best[name] = Math.min(best[name] ?? Infinity, performance.now() - from);
    }
  }
  return best;
};

try {
  let output = '';
  const url = await new Promise((done, fail) => {
    host.stdout.setEncoding('utf8').on('data', s => { output += s; const m = /ws:\/\/\S+(?=\s)/.exec(output); if (m) done(m[0]); });
    host.once('exit', code => fail(new Error('the host left with ' + code)));
  });
  const browser = await chromium.connectOverCDP(url), page = await browser.newPage();
  for (const seed of [3, 11]) assert.deepEqual(await page.evaluate(atRandom, seed), []);
  const {list, like} = await page.evaluate(loop), times = `${list.toFixed(1)} ms in an array, ${like.toFixed(1)} in an object like one`;
  console.log(times);
  assert.ok(list < 0.08 * like, times);
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
}
