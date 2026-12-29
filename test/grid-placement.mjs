// Items of a grid that say no place find the free cells through a table of the
// taken ones. They must go where the specification puts them, and a large grid
// must not take much longer than one whose items say their place.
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
    main { width: 0; height: 0; align-content: start }
  </style><main></main>`);

  // Random grids against the steps of the specification, one after the other,
  // on a plain list of the items placed so far.
  const wrong = await page.evaluate(() => {
    let seed = 5;
    const any = n => (seed = seed * 16807 % 2147483647) % n;
    const main = document.querySelector('main'), out = [];
    const place = (items, column, dense, explicit) => {
      // major and minor: rows and columns, or columns and rows
      const all = items.map(x => column ? {a: x.c, an: x.cs, b: x.r, bn: x.rs} : {a: x.r, an: x.rs, b: x.c, bn: x.cs});
      const before = k => Math.max(0, ...all.map(x => x[k] === null ? 0 : -x[k]));
      const a0 = before('a'), b0 = before('b'), done = [];
      let size = explicit[column ? 1 : 0] + b0;
      for (const x of all) {
        if (x.a !== null) x.a += a0;
        if (x.b !== null) x.b += b0;
        size = Math.max(size, (x.b ?? 0) + x.bn);
      }
      const fits = (x, a, b) => done.every(y => a >= y.a + y.an || y.a >= a + x.an || b >= y.b + y.bn || y.b >= b + x.bn);
      const put = (x, a, b) => { x.a = a; x.b = b; done.push(x); };
      for (const x of all) if (x.a !== null && x.b !== null) put(x, x.a, x.b);
      const ends = {};
      for (const x of all) if (x.a !== null && x.b === null) {
        let b = dense ? 0 : ends[x.a] ?? 0;
        while (!fits(x, x.a, b)) b++;
        ends[x.a] = b + x.bn;
        put(x, x.a, b);
        size = Math.max(size, b + x.bn);
      }
      let a = 0, b = 0;
      for (const x of all) if (x.a === null) {
        if (dense) a = b = 0;
        if (x.b !== null) {
          if (x.b < b) a++;
          b = x.b;
          while (!fits(x, a, b)) a++;
        } else while (b + x.bn > size || !fits(x, a, b)) if (++b + x.bn > size) { b = 0; a++; }
        put(x, a, b);
        b += x.bn;
      }
      return all.map(x => column ? [x.a, x.b, x.an, x.bn].join() : [x.b, x.a, x.bn, x.an].join());
    };
    for (let i = 0; i < 400 && out.length < 3; i++) {
      const column = !any(2), dense = !any(2), explicit = [1 + any(6), 1 + any(4)], lines = any(4);
      main.style.cssText = `grid-template: repeat(${explicit[1]}, 10px) / repeat(${explicit[0]}, 10px); grid-auto-flow: ${column ? 'column' : 'row'}${dense ? ' dense' : ''}`;
      const items = Array.from({length: 2 + any(i % 4 ? 30 : 90)}, (_, n) => {
        const x = {n, order: any(8) ? 0 : any(3) - 1, css: ''};
        for (const [p, k, count] of [['column', 'c', explicit[0]], ['row', 'r', explicit[1]]]) {
          const span = any(3) ? 1 : 1 + any(4), at = any(4) < lines && any(3) ? any(9) - 2 : null;
          x[k] = at; x[k + 's'] = span;
          // a line before the first one is counted from the end
          const start = at === null ? 'auto' : at >= 0 && any(2) ? at + 1 : at < count + 1 ? at - count - 1 : at + 1;
          x.css += `grid-${p}: ${start} / span ${span};`;
        }
        return x;
      });
      main.innerHTML = items.map(x => `<i style="${x.css} order: ${x.order}"></i>`).join('');
      const sorted = [...items].sort((x, y) => x.order - y.order || x.n - y.n), want = [];
      place(sorted, column, dense, explicit).forEach((at, k) => { want[sorted[k].n] = at; });
      const got = [...main.children].map(e => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight].map(v => v / 10).join());
      const k = got.findIndex((at, n) => at !== want[n]);
      if (k >= 0) out.push(`grid ${i}: ${main.style.cssText} item ${k} ${items[k].css} is at ${got[k]}, not ${want[k]}`);
    }
    return out;
  });
  assert.deepEqual(wrong, []);

  // What the model above leaves out.
  const places = await page.evaluate(() => {
    const main = document.querySelector('main');
    const z = (css, items, find = '*') => {
      main.style.cssText = css;
      main.innerHTML = items;
      return [...main.querySelectorAll(find)].map(e => {
        const m = main.getBoundingClientRect(), r = e.getBoundingClientRect();
        return [r.x - m.x, r.y - m.y].map(v => v / 10).join();
      }).join(' ');
    };
    const i = (css = '') => `<i style="${css}"></i>`, few = n => i().repeat(n);
    return {
      names: z('grid-template-columns: [a] 10px [b] 10px [a] 10px [b]', i('grid-column: b') + few(3) + i('grid-column: a 2') + i('grid-column: span b 2') + few(6)),
      areas: z('grid-template: "x y y" 10px "x . z" 10px / 10px 10px 10px', few(2) + i('grid-area: y') + i('grid-area: x') + i('grid-row: z') + few(6)),
      subgrid: z('grid-template-columns: repeat(4, 10px)', few(1) + `<b style="grid-column: span 3; grid-row: span 4; grid-template: subgrid / subgrid">${few(1)}${i('grid-column: 2 / span 2')}${few(4)}${i('grid-row: 2')}${few(3)}</b>` + few(4), 'i'),
      far: z('grid-template-columns: repeat(3, 10px)', i('grid-row: 9000; grid-column: 2') + few(5) + i('grid-row: 9000') + i('grid-row: 9000') + few(2)),
      wide: z('grid-template-columns: repeat(2, 10px); grid-auto-flow: dense', few(1) + i('grid-column: span 5000; grid-row: span 50') + few(10)),
      hidden: z('grid-template-columns: repeat(3, 10px)', few(2) + i('position: absolute; left: 0; top: 0') + i('display: none') + few(8), 'i[style=""]'),
    };
  });
  // As in Chromium.
  assert.deepEqual(places, {
    names: '1,0 2,0 0,1 1,1 2,1 0,2 1,2 2,2 0,3 1,3 2,3 0,4',
    areas: '2,1 0,2 1,0 0,0 1,1 1,2 2,2 0,3 1,3 2,3 0,4',
    subgrid: '0,0 1,0 2,0 2,1 3,1 1,2 2,2 1,1 3,2 1,3 2,3 0,1 0,2 0,3 0,4',
    far: '1,8999 0,0 1,0 2,0 0,1 1,1 0,8999 2,8999 2,1 0,2',
    wide: '0,0 0,1 1,0 2,0 3,0 4,0 5,0 6,0 7,0 8,0 9,0 10,0',
    hidden: '0,0 1,0 2,0 0,1 1,1 2,1 0,2 1,2 2,2 0,3',
  });

  // 8,000 items in the first row that has room, by hand and by the engine.
  for (const [name, flow, css, by] of [
    ['one after the other', 'row', '', i => `grid-area: ${1 + Math.floor(i / 8)} / ${1 + i % 8}`],
    ['dense', 'dense', 'grid-column: span 3', i => `grid-area: ${1 + Math.floor(i / 2)} / ${1 + i % 2 * 3} / auto / span 3`],
    ['below a line', 'row', 'grid-column: 2', i => `grid-area: ${1 + i} / 2`],
    ['along a line', 'column', 'grid-column: 1', i => `grid-area: ${1 + i} / 1`],
  ]) {
    const slower = await page.evaluate(([flow, css, by]) => {
      const main = document.querySelector('main'), at = (0, eval)(by);
      main.style.cssText = `grid-template-columns: repeat(8, 10px); grid-auto-flow: ${flow}`;
      const time = place => {
        main.innerHTML = Array.from({length: 8000}, (_, i) => `<i style="${place(i)}"></i>`).join('');
        main.offsetHeight;
        const times = [];
        for (let i = 0; i < 3; i++) {
          main.style.paddingTop = `${i + 1}px`;
          const start = performance.now();
          main.offsetHeight;
          times.push(performance.now() - start);
        }
        return Math.min(...times);
      };
      return time(() => css) / time(at);
    }, [flow, css, String(by)]);
    console.log(`8,000 items ${name}: ${slower.toFixed(1)} times the time of items with a place`);
    assert(slower < 3, `items ${name} take ${slower.toFixed(1)} times as long as items with a place`);
  }
  await browser.close();
} finally {
  host.kill();
  await exited;
}
