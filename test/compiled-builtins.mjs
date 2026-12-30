// Built-in methods that compiled code answers without leaving its loop: the
// results are compared with Node's, in new code and in compiled code, on odd
// receivers and after a method was replaced. KS_HOST names a native host;
// without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

process.env.TZ = 'UTC'; // the time zone of the engine
const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const results = String.raw`(() => {
const lines = [], none = () => 0;
const show = v => typeof v === 'number' ? (Object.is(v, -0) ? '-0' : String(v)) : typeof v === 'string' ? v : v === null ? 'null' : Array.isArray(v) ? '[' + v.map(show) + ']' : typeof v;
const attempt = (f, ...a) => { try { return show(f(...a)); } catch (e) { return 'threw ' + e.name; } };
// Each function runs a few times first, then often enough to be compiled.
const both = (name, f, ...sets) => {
  for (const a of sets) lines.push(name + ' new ' + attempt(f, ...a()));
  for (let i = 0; i < 200; i++) attempt(f, ...sets[0]());
  for (const a of sets) lines.push(name + ' compiled ' + attempt(f, ...a()));
};

const getters = ['getTime', 'valueOf', 'getFullYear', 'getMonth', 'getDate', 'getDay', 'getHours', 'getMinutes', 'getSeconds', 'getMilliseconds',
  'getTimezoneOffset', 'getUTCFullYear', 'getUTCMonth', 'getUTCDate', 'getUTCDay', 'getUTCHours', 'getUTCMinutes', 'getUTCSeconds', 'getUTCMilliseconds'];
const times = [5e11, 0, -1, -62198755200001, 951782400000, 8.64e15, -8.64e15, NaN, 1709251199999];
for (const name of getters) {
  const call = new Function('d', 'return d.' + name + '()'), loop = new Function('d', 'let s = []; for (let i = 0; i < 30; i++) s[i % 2] = d.' + name + '(); return s');
  for (const f of [call, loop]) both(name, f, ...times.map(t => () => [new Date(t)]), () => [Object.assign(new Date(7), {[name]: () => 'own'})],
    () => [Object.assign(new Date(7), {other: 1})], () => [{}], () => [Object.create(new Date(5))], () => [Object.setPrototypeOf(new Date(5), null)], () => [null],
    () => [new (class extends Date { [name]() { return 'class'; } })(3)], () => [new Proxy(new Date(5), {})]);
  const old = Date.prototype[name];
  Date.prototype[name] = () => 'replaced'; lines.push(attempt(call, new Date(5))); Date.prototype[name] = old; lines.push(attempt(call, new Date(5)));
}
both('time changes', d => { const r = []; for (let i = 0; i < 30; i++) { r.push(d.getTime()); d.setTime(d.getTime() * 2 + 1); } return r; }, () => [new Date(3)]);
return JSON.stringify(lines);
})()`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  assert.deepEqual(JSON.parse(await page.evaluate(results)), JSON.parse(runInNewContext(results)));
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
