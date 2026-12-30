// A line of a grid is looked for by name in one pass over the names. Items must
// go where the steps of the specification put them, taken line by line, and
// many named lines must not take much longer than numbered ones.
// KS_HOST names a native host; without it the Node host runs.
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
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><style>
    body { margin: 0 }
    main, main * { display: grid; grid-auto-columns: 10px; grid-auto-rows: 10px; justify-content: start }
  </style><main></main>`);

  const wrong = await page.evaluate(() => {
    let seed = 9;
    const any = n => (seed = seed * 16807 % 2147483647) % n, pick = l => l[any(l.length)];
    const main = document.querySelector('main'), out = [];
    // Line k of those called `name`, counted from the end for a negative k.
    // Lines beyond the template have every name.
    const nth = (lines, name, k) => {
      const n = lines.length - 1;
      let left = Math.abs(k), l = k > 0 ? -1 : n + 1;
      while (left) { l += Math.sign(k); if (l < 0 || l > n || lines[l].includes(name)) left--; }
      return l;
    };
    // What a side says: a line, or a span up to the k-th line of a name.
    const side = (lines, text, end) => {
      if (text === 'auto') return null;
      const [, span, name, count] = /^(span )?(\w+) ?(-?\d+)?$/.exec(text);
      if (span) return {name, count: +(count || 1)};
      const own = name + (end ? '-end' : '-start'), at = lines.findIndex(l => l.includes(own));
      return !count && at >= 0 ? at : nth(lines, name, +(count || 1));
    };
    const beyond = (lines, at, {name, count}, step) => {
      const n = lines.length - 1;
      while (count) { at += step; if ((step > 0 ? at > n : at < 0) || lines[at]?.includes(name)) count--; }
      return at;
    };
    const place = (lines, from, to) => {
      let a = side(lines, from, false), b = side(lines, to, true);
      if (typeof a === 'number' && typeof b === 'number') return a === b ? [a, a + 1] : [Math.min(a, b), Math.max(a, b)];
      if (typeof a === 'number') return [a, b ? beyond(lines, a, b, 1) : a + 1];
      return [a ? beyond(lines, b, a, -1) : b - 1, b];
    };
    for (let round = 0; round < 1500; round++) {
      const n = any(6) + 1;
      const lines = Array.from({length: n + 1}, () => Array.from({length: any(3)}, () => pick(['a', 'b', 'c', 'a-start', 'a-end', 'b-start', 'c-end'])));
      const columns = any(2) === 0, axis = columns ? 'column' : 'row';
      const word = () => `${pick(['a', 'b', 'c', 'd'])}${pick(['', '', ' 1', ' 2', ' -1', ' -2'])}`;
      const span = () => `span ${pick(['a', 'b', 'c', 'd'])}${pick(['', '', ' 2'])}`;
      const items = Array.from({length: any(3) + 1}, () => {
        const sides = [word(), pick([word, span, () => 'auto'])()];
        return any(2) ? sides : sides.reverse();
      });
      const template = lines.map((l, i) => `[${l.join(' ')}]${i < n ? ' 10px' : ''}`).join(' ');
      main.innerHTML = `<div style="grid-template-${axis}s:${template}">${items.map(([a, b]) => `<p style="grid-${axis}:${a}/${b};margin:0"></p>`).join('')}</div>`;
      const want = items.map(([a, b]) => place(lines, a, b)), first = Math.min(0, ...want.map(w => w[0]));
      const box = main.firstChild.getBoundingClientRect();
      [...main.firstChild.children].forEach((p, i) => {
        const r = p.getBoundingClientRect();
        const got = (columns ? [r.left - box.left, r.right - box.left] : [r.top - box.top, r.bottom - box.top]).map(v => Math.round(v / 10) + first);
        if (got.join() !== want[i].join()) out.push(`${template}: ${items[i].join(' / ')} is ${got}, not ${want[i]}`);
      });
    }
    return out;
  });
  assert.deepEqual(wrong.slice(0, 5), []);

  // As many items as lines, the lines said by name or by number.
  const slower = await page.evaluate(() => {
    const main = document.querySelector('main'), n = 600, all = f => Array.from({length: n}, (_, i) => f(i)).join('');
    const time = (style, row) => {
      main.innerHTML = `<div style="${style}">${all(i => `<p style="grid-row:${row(i)};margin:0"></p>`)}</div>`;
      const start = performance.now();
      main.offsetHeight;
      return performance.now() - start;
    };
    const named = () => time(`grid-template-rows:${all(i => `[r${i}] 10px `)}`, i => 'r' + i);
    const areas = () => time(`grid-template-areas:${all(i => `'r${i}' `)}`, i => 'r' + i);
    const numbered = () => time(`grid-template-rows:${all(() => '10px ')}`, i => i + 1);
    const best = f => Math.min(f(), f(), f());
    const plain = best(numbered);
    return [best(named) / plain, best(areas) / plain];
  });
  // It was over 50 times as long when each line went through all names.
  assert.ok(Math.max(...slower) < 20, `named lines take ${slower.map(x => x.toFixed(1))} times as long as numbered ones`);
  await browser.close();
} finally {
  host.kill();
  await exited;
}
console.log(`PASS named grid lines on the ${native ? 'native' : 'Node'} host`);
