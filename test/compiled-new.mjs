// Compiled code runs a compiled constructor in a run of its own. The calls that
// wait for the `new` must be in the traces from there, once each and in order,
// with their places. The results are compared with Node's. KS_HOST names a
// native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// At the top level, where a function may call itself directly.
const results = `// The innermost calls, ten at most: new or not, function and place. Of Derived
// only the line: the column of a call of super differs without compiled code too.
const where = error => {
  const calls = [];
  for (const line of error.stack.split('\\n').slice(1)) {
    const call = /at (new )?(?:[\\w$]+\\.)*([\\w$]+) \\(.*?:(\\d+:\\d+)\\)/.exec(line);
    if (!call || call[2] === 'start') break;
    if (call[2] !== 'look') calls.push((call[1] || '') + call[2] + ' ' + (call[2] === 'Derived' ? parseInt(call[3]) : call[3]));
  }
  return calls.join(', ');
};
let seen = [];
const look = () => { seen.push(where(new Error('x'))); };
const slow = n => [n].map(x => x + 1)[0];

class Plain { constructor(n) { this.n = n; look(); } }
class Outer { constructor(n) { slow(n); this.a = new Plain(n); look(); this.b = new Plain(n + 1); } }
class Derived extends Plain {
  constructor(n) {
    super(n);
    look();
    this.m = slow(n);
  }
}
function Old(n) { if (n > 0) this.next = new Old(n - 1); else look(); slow(n); }
function Either(n) { look(); if (n > 0) return new.target ? Either(n - 1) : new Either(n - 1); return {n}; }
class Bad { constructor(n) { slow(n); if (n > 2) throw new Error('bad ' + n); this.n = n; } }

function one(n) { const made = new Plain(n); return made.n; }
function two(n) {
  const before = one(n);
  look();
  return before + new Outer(n).b.n + new Derived(n).m;
}
// Calls of itself wait below and above.
function down(n) {
  if (n === 0) return two(1);
  const r = down(n - 1);
  if (n < 3) new Plain(n);
  return r + 1;
}
function caught(n) {
  try { return new Bad(n).n; } catch (e) { look(); return e.message + where(e); }
}
// What waits keeps its variables when a constructor makes much garbage.
class Big { constructor(n) { this.parts = []; for (let i = 0; i < 60; i++) this.parts.push({i, text: 'x' + i + n}); slow(n); } }
function keeps(n) {
  const mine = {text: 'n' + n};
  const read = () => mine.text + this.name + arguments.length;
  const big = new Big(n);
  const below = n > 0 ? keeps.call({name: 'o' + n}, n - 1, n) : [];
  below.push(read() + big.parts[59].text);
  return below;
}
class Endless { constructor(n) { this.next = new Endless(slow(n)); } }
const start = (f, ...a) => { try { return f(...a); } catch (e) { return e.name; } };
const out = [];
for (let round = 0; round < 40; round++) {
  seen = [];
  const values = [];
  for (let i = 0; i < 5; i++) {
    values.push(start(two, i), start(down, i + 2), start(caught, i), start(n => new Old(n).next === undefined, i), start(n => new Either(n).n, i));
    values.push(start(n => new Outer(n).a.n, i));
  }
  values.push(start(() => keeps.call({name: 'o'}, 40)), round < 3 ? start(() => new Endless(0)) : 0);
  out.push([values, seen]);
}
JSON.stringify(out);
`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const wanted = JSON.parse(runInNewContext(results)), got = JSON.parse(await page.evaluate(results));
  assert(wanted[0][1].length > 50 && wanted[0][1].every(calls => calls));
  for (let i = 0; i < wanted.length; i++) assert.deepEqual(got[i], wanted[i], `round ${i}`);
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
