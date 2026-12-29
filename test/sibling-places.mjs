// :first-child, :nth-child() and the like, asked while the parents take turns: the
// place of an element must be right in every tree and after every change, and finding
// it must not take longer with more parents. KS_HOST names a native host; without it
// the Node host runs.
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
  await page.setContent('<!doctype html><body>');
  const cdp = await page.context().newCDPSession(page);

  // Nested lists that change at random, against the places counted in plain code.
  await page.evaluate(() => {
    let seed = 7;
    const any = n => (seed = seed * 16807 % 2147483647) % n, one = list => list[any(list.length)];
    const same = (a, b) => a.localName === b.localName && a.namespaceURI === b.namespaceURI;
    const place = (e, typed, back) => {
      let n = 1;
      for (let s = e; (s = back ? s.nextSibling : s.previousSibling);) if (s.nodeType === 1 && (!typed || same(s, e))) n++;
      return n;
    };
    const fits = (n, a, b) => (a ? (n - b) % a === 0 && (n - b) / a >= 0 : n === b);
    const rules = {};
    for (const typed of [false, true]) for (const back of [false, true]) {
      const last = back ? 'last-' : '', kind = typed ? 'of-type' : 'child';
      rules[`:${back ? 'last' : 'first'}-${kind}`] = e => place(e, typed, back) === 1;
      for (const [text, a, b] of [['odd', 2, 1], ['3n+2', 3, 2], ['-n+4', -1, 4], ['n+9', 1, 9], ['2', 0, 2], ['12', 0, 12]])
        rules[`:nth-${last}${kind}(${text})`] = e => fits(place(e, typed, back), a, b);
    }
    rules[':only-child'] = e => place(e, false, false) === 1 && place(e, false, true) === 1;
    rules[':only-of-type'] = e => place(e, true, false) === 1 && place(e, true, true) === 1;
    rules['i:nth-child(even)'] = e => e.localName === 'i' && place(e, false, false) % 2 === 0;
    rules[':nth-child(odd) > :nth-last-child(odd)'] = e => !!e.parentElement && place(e, false, true) % 2 === 1 && place(e.parentElement, false, false) % 2 === 1;
    rules[':nth-child(even of i)'] = e => { let n = 0; if (e.localName !== 'i') return false; for (let s = e; s; s = s.previousElementSibling) if (s.localName === 'i') n++; return n % 2 === 0; };
    const names = Object.keys(rules), svg = 'http://www.w3.org/2000/svg';
    const make = depth => {
      const kind = any(8);
      if (kind === 0) return document.createTextNode(' ');
      if (kind === 1) return document.createComment('c');
      const e = kind === 2 ? document.createElementNS(svg, 'i') : document.createElement(one(['i', 'i', 'b', 'u']));
      if (depth) for (let i = one([0, 1, 3, 14]); i > 0; i--) e.append(make(depth - 1));
      return e;
    };
    const style = document.head.appendChild(document.createElement('style'));
    const text = names.map((r, i) => `${r} { --r${i}: yes }`).join('\n');
    style.textContent = '* { ' + names.map((_, i) => `--r${i}: no`).join('; ') + ' }\n' + text;
    const shown = document.body.appendChild(document.createElement('main')), loose = document.createElement('main');
    const shadow = document.body.appendChild(document.createElement('div')).attachShadow({mode: 'open'});
    shadow.appendChild(style.cloneNode(true));
    const roots = [shown, loose, document.createDocumentFragment(), shadow];
    for (const root of roots) for (let i = 0; i < 14; i++) root.append(make(2));

    // Returns what is wrong after some more changes.
    globalThis.more = steps => {
      const out = [];
      for (let step = 0; step < steps; step++) {
        const root = one(roots), all = [...root.querySelectorAll('*:not(style)')], spot = any(4) ? one(all) : root;
        const what = any(5), kids = [...spot.childNodes].filter(n => n.localName !== 'style');
        if (what < 2) spot.insertBefore(make(1), kids.length ? one(kids) : null);
        else if (what === 2 && kids.length) one(kids).remove();
        else if (what === 3 && kids.length) spot.append(one(kids));
        else if (spot !== root) spot.replaceWith(make(2));
        // A few selectors at a time, so that what one leaves behind meets another.
        for (let k = 0; k < 3; k++) {
          const i = any(names.length), r = names[i], from = one(roots), where = `${step}: ${r} in ${roots.indexOf(from)}`;
          const now = [...from.querySelectorAll('*:not(style)')], want = now.filter(rules[r]);
          const got = [...from.querySelectorAll(r)].filter(e => e.localName !== 'style');
          if (got.length !== want.length || got.some((e, j) => e !== want[j])) out.push(`${where}: ${got.length}, not ${want.length}`);
          if (now.length) {
            const e = one(now);
            if (e.matches(r) !== rules[r](e)) out.push(`${where}: matches()`);
            if (from === shown || from === shadow) {
              if ((getComputedStyle(e).getPropertyValue(`--r${i}`) === 'yes') !== rules[r](e)) out.push(`${where}: style`);
            }
          }
        }
        if (out.length > 5) break;
      }
      return out;
    };
  });
  for (let i = 0; i < 6; i++) {
    assert.deepEqual(await page.evaluate(() => more(80)), []);
    // The nodes that were taken out make place for new ones.
    await cdp.send('HeapProfiler.collectGarbage');
  }

  // Growth, next to a query of the same size that asks for no place. Counting from
  // the first row again after each cell takes more than a hundred times as long.
  await page.setContent('<!doctype html><body>');
  const growth = await page.evaluate(() => {
    const time = (f, s) => Math.min(...[0, 1, 2].map(() => { const t = performance.now(); f(s); return performance.now() - t; })), out = {};
    const all = s => document.querySelectorAll(s).length;
    document.body.innerHTML = '<p><i>a</i><b>b</b></p>'.repeat(6000);
    const plain = time(all, 'p i, p b');
    for (const s of [':first-child', ':last-child', ':first-of-type', ':nth-child(odd)', ':nth-last-child(odd)', ':nth-of-type(odd)', ':nth-last-of-type(odd)', ':nth-child(3)'])
      out[s] = [time(all, s), plain];
    document.body.innerHTML = '<dt></dt><dd></dd>'.repeat(6000);
    out['types that take turns'] = [time(all, ':nth-of-type(odd)'), plain];
    return out;
  });
  console.log(growth);
  for (const [what, [took, control]] of Object.entries(growth)) {
    assert(took < Math.max(control, 1) * 20, `${what}: ${took.toFixed(1)} ms, next to ${control.toFixed(1)} ms`);
  }
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
