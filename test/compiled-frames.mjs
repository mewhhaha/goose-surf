// Compiled calls that wait get a frame before anything that needs the VM. These
// frames are written once: the cost must not grow with the depth, and errors,
// stack traces, collections and closures must never see an old one. The results
// are compared with Node's. KS_HOST names a native host; without it the Node
// host runs.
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
const results = `// The functions and places of the innermost calls, ten at most.
const where = () => {
  const lines = new Error('x').stack.split('\\n').slice(2).map(line => /at (?:new )?(?:[\\w$]+\\.)*([\\w$]+) \\(.*?:(\\d+:\\d+)\\)/.exec(line));
  const calls = [];
  for (const line of lines) { if (!line || line[1] === 'start') break; calls.push(line[1] + ' ' + line[2]); }
  return calls.join(' ');
};
let seen = [];
const look = () => { seen.push(where()); };
const slow = n => [n].map(x => x + 1)[0];

// The same depth again and again, by other ways: each call must show its own place.
function left(n, ways) {
  if (n === 0) { look(); return 1; }
  slow(n);
  if (ways & 1) return left(n - 1, ways >> 1) + 1;
  if (n & 1) return right(n - 1, ways >> 1) + 1;
  return left(n - 1, ways >> 1) +
    slow(1);
}
function right(n, ways) {
  if (n === 0) { look(); return 2; }
  const first = ways & 1 ? left(n - 1, ways >> 1) : 0;
  slow(n);
  return first + right(n - 1, ways >> 1);
}
// Only direct calls of itself, with a slow step before, between and after them.
function tree(n) {
  if (n === 0) { look(); return 1; }
  slow(n);
  const a = tree(n - 1);
  look();
  const b = n > 2 ? tree(n - 2) :
    slow(0);
  look();
  return a + b;
}
class Node { constructor(n) { slow(n); if (n > 0) this.next = new Node(n - 1); else look(); slow(n); this.n = left(n & 3, n); } }
// A constructor has its frames where those of the calls that wait were.
const twice = n => slow(n) + slow(n + 1);
class Slow { constructor(n) { slow(n); this.n = twice(n); } }
function makes(n, ways) {
  slow(n);
  if (n === 0) { look(); return 0; }
  const made = ways & 1 ? new Slow(n).n : 0;
  look();
  const below = makes(n - 1, ways >> 1);
  const more = ways & 2 ? new Slow(n).n : 0;
  look();
  return made + below + more;
}
// Compiled code below a callback of a built-in uses the same places.
function through(n) {
  slow(n);
  if (n === 0) { look(); return 0; }
  const r = [n - 1].map(m => { slow(m); return m & 1 ? through(m) : tree(1) + through(m); })[0];
  look();
  return r + 1;
}
function fails(n) {
  slow(n);
  if (n === 0) throw new Error(where());
  if (n % 3) return fails(n - 1);
  try { return fails(n - 1); } catch (e) { slow(n); look(); if (n > 5) throw e; return e.message.length; } finally { look(); }
}
// Closures, this and arguments of the calls that wait outlive collections.
function keeps(n) {
  const mine = {n, text: 'n' + n};
  let made = [];
  for (let i = 0; i < 40; i++) made.push({i, text: 'x' + i + n});
  const read = () => mine.n + mine.text + this.name + arguments.length;
  const below = n > 0 ? keeps.call({name: 'o' + n}, n - 1, n) : [];
  slow(n);
  below.push(read() + made[39].text);
  return below;
}
const start = (f, ...a) => { try { return f(...a); } catch (e) { return e.name + ' ' + e.message; } };
const out = [];
for (let round = 0; round < 12; round++) {
  seen = [];
  const values = [];
  for (let ways = 0; ways < 32; ways++) values.push(start(left, 5 + ways % 3, ways), start(right, 6, ways), start(makes, 4, ways));
  values.push(start(tree, 7), start(n => new Node(n).n, 9), start(through, 9), start(fails, 14), start(() => keeps.call({name: 'o'}, 60)));
  out.push([values, seen]);
}
for (let i = 0; i < 40; i++) out.push(start(() => keeps.call({name: 'o'}, 90)));
JSON.stringify(out);
`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const wanted = JSON.parse(runInNewContext(results)), got = JSON.parse(await page.evaluate(results));
  assert(wanted[0][1].length > 100 && wanted[0][1].every(calls => calls));
  for (let i = 0; i < wanted.length; i++) assert.deepEqual(got[i], wanted[i], `round ${i}`);

  // The same number of slow steps, at the end of a few or of many calls.
  const {shallow, deep} = await page.evaluate(() => {
    const steps = () => { let sum = 0; for (let i = 0; i < 3000; i++) sum += Reflect.get([i], 0); return sum; };
    const other = n => n === 0 ? steps() : below(n - 1);
    const below = n => n === 0 ? steps() : other(n - 1);
    const time = n => {
      let least = Infinity;
      for (let i = 0; i < 15; i++) { const t = performance.now(); below(n); least = Math.min(least, performance.now() - t); }
      return least;
    };
    time(5);
    return {shallow: time(5), deep: time(300)};
  });
  console.log(`3,000 slow steps take ${shallow.toFixed(2)} ms under 5 calls and ${deep.toFixed(2)} ms under 300`);
  assert(deep < shallow * 3 + 1, 'a slow step costs more the more calls wait');
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
