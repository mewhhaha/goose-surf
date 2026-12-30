// Marks and measures are kept by name. Whatever is asked for must come out as
// from a plain list of all entries, and what is asked for by name must not take
// longer because of entries with other names.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

// How often the entries are looked at, counted in the source itself.
const reads = count => {
  let looked = 0;
  const source = readFileSync(new URL('../src/web/5-performance.js', import.meta.url), 'utf8');
  const hide = (o, key, value) => Object.defineProperty(o, key, {writable: true, value: value?.entryType
    ? new Proxy(value, {get(target, k) { looked++; return target[k]; }}) : value});
  const G = {}, K = {origin: 0, now: () => 1};
  new Function('G', 'K', '$', 'EventTarget', 'hide', 'need', 'tag', 'illegal', 'str', 'fail', 'onHandlers', 'getters',
    source + '\nG.PerformanceMeasure = PerformanceMeasure;')(G, K, {symbol: Symbol}, class {}, hide, () => {}, () => {},
    () => {}, String, message => { throw new Error(message); }, () => {}, (o, all) => {
      for (const k in all) Object.defineProperty(o, k, {get: all[k]});
    });
  const p = G.performance;
  p.mark('first');
  for (let i = 0; i < count; i++) { p.mark('mark' + i); p.measure('measure' + i, 'first'); }
  looked = 0;
  assert.equal(p.measure('last', 'first', 'mark0').duration, 0);
  assert.equal(p.getEntriesByName('mark1').length, 1);
  assert.equal(p.getEntriesByName('mark1', 'mark').length, 1);
  assert.equal(p.getEntriesByName('measure1', 'measure').length, 1);
  p.clearMarks('mark2');
  p.clearMeasures('measure2');
  assert.equal(p.getEntriesByName('mark2').length + p.getEntriesByName('measure2').length, 0);
  return looked;
};
assert.equal(reads(2000), reads(20), 'entries with other names are looked at');

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><p>text</p>');
  const wrong = await page.evaluate(() => {
    let seed = 11;
    const any = n => (seed = seed * 16807 % 2147483647) % n;
    const names = ['a', 'b', 'constructor', '__proto__', '', '7', 'undefined'], name = () => names[any(names.length)];
    const p = performance, out = [];
    performance.clearMarks(); performance.clearMeasures();
    const others = p.getEntries();
    let list = [];
    // Equal starts stay in the order in which the entries were made.
    const sorted = l => l.map((e, i) => [e, i]).sort((x, y) => x[0].startTime - y[0].startTime || x[1] - y[1]).map(x => x[0]);
    const check = (what, got, want) => {
      if (got.length !== want.length || got.some((e, i) => e !== want[i])) out.push(`${what}: ${got.map(e => e.name)} instead of ${want.map(e => e.name)}`);
    };
    for (let step = 0; step < 1500; step++) {
      const n = name(), type = any(2) ? 'mark' : 'measure';
      const act = any(12);
      if (act < 5) list.push(p.mark(n, {startTime: any(4)}));
      else if (act < 9) {
        const last = list.findLast(e => e.entryType === 'mark' && e.name === n);
        let made = null;
        try { made = p.measure(name(), n, undefined); } catch (e) { if (last || e.name !== 'SyntaxError') out.push(`${n}: ${e}`); }
        if (made) list.push(made);
        if (made && made.startTime !== last?.startTime) out.push(`measured from ${made.startTime}, not from the last mark ${n}`);
      } else {
        const all = any(20) === 0;
        if (type === 'mark') all ? p.clearMarks() : p.clearMarks(n); else all ? p.clearMeasures() : p.clearMeasures(n);
        list = list.filter(e => e.entryType !== type || !all && e.name !== n);
      }
      check(`name ${n}`, p.getEntriesByName(n), sorted(list.filter(e => e.name === n)));
      check(`name ${n}, ${type}`, p.getEntriesByName(n, type), sorted(list.filter(e => e.name === n && e.entryType === type)));
      check(type, p.getEntriesByType(type), sorted(list.filter(e => e.entryType === type)));
      if (step % 10 === 0) check('all', p.getEntries().filter(e => !others.includes(e)), sorted(list));
    }
    // What the page gets is its own list.
    p.clearMarks(); p.clearMeasures();
    const kept = p.mark('own');
    p.getEntriesByName('own').length = 0; p.getEntriesByName('own', 'mark').length = 0;
    check('own list', p.getEntriesByName('own', 'mark'), [kept]);
    const [document] = p.getEntriesByType('navigation');
    check('the document', p.getEntriesByName(document.name), [document]);
    check('the document as such', p.getEntriesByName(document.name, 'navigation'), [document]);
    check('the document as a mark', p.getEntriesByName(document.name, 'mark'), []);
    return out;
  });
  assert.deepEqual(wrong.slice(0, 5), []);
  await browser.close();
} finally {
  host.kill();
  await exited;
}
console.log(`PASS timeline names on the ${native ? 'native' : 'Node'} host`);
