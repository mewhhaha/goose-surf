// Inline styles written one property at a time, lists of computed names and
// sheets that need a scan: what pages read back, and that the cost of a step
// does not grow with everything around it. Times are only compared with those
// of similar work in the same page.
// KS_HOST names a native host; without it the Node host runs. --chromium checks
// the expected results themselves.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');

// The sheet of the check `addresses`.
const css = '.x{color:red}@media all{.y{--v:url(v.png);background-image:url(b.png)}}\n.a\\:b{background-image:url("c.png")}' +
  '.z--v:hover{background-image:url(d.png)}.w{--v:{a:b};--u:url(u.png)}.q{--s:"}";background-image:url(e.png)}';

const checks = {
  // A block with many declarations, read back after every kind of write.
  largeBlock: [() => {
    const e = document.body.appendChild(document.createElement('div')), s = e.style, seen = [];
    const model = new Map();
    const put = (name, value, priority = '') => {
      s.setProperty(name, value, priority);
      if (value === '') model.delete(name); else model.set(name, value + (priority && ' !important'));
      const text = [...model].map(([n, v]) => `${n}: ${v};`).join(' ');
      if (e.getAttribute('style') !== text || s.cssText !== text || e.cloneNode().style.cssText !== text ||
        s.length !== model.size || [...s].join() !== [...model.keys()].join()) seen.push([name, value, e.getAttribute('style')]);
    };
    for (let i = 0; i < 12; i++) put('--v' + i, i + 'px');
    put('--v3', 'x'); put('color', 'red'); put('--v0', '1', 'important'); put('color', 'blue', 'important');
    put('--v5', ''); put('--v5', 'last'); put('--v5', 'again'); put('opacity', '0.5'); put('--v11', '2');
    s.color = 'no colour'; put('--v1', '3');
    e.setAttribute('style', 'top: 1px'); model.clear(); model.set('top', '1px'); put('--v1', '4');
    return seen;
  }, []],
  // The last longhand of a shorthand joins the lines of the others; taking
  // one away or changing its priority parts them.
  shorthands: [() => {
    const s = document.createElement('div').style, seen = [], ends = () => seen.push(s.cssText.replace(/--v\d: 0; /g, ''));
    for (let i = 0; i < 9; i++) s.setProperty('--v' + i, '0');
    s.paddingTop = '1px'; s.paddingRight = '1px'; s.paddingBottom = '1px'; ends();
    s.paddingLeft = '1px'; ends();
    s.paddingLeft = '2px'; ends();
    s.setProperty('padding-top', '1px', 'important'); ends();
    s.padding = 'var(--v1)'; ends();
    s.paddingTop = '3px'; ends();
    return seen;
  }, ['padding-top: 1px; padding-right: 1px; padding-bottom: 1px;', 'padding: 1px;', 'padding: 1px 1px 1px 2px;',
    'padding-top: 1px !important; padding-right: 1px; padding-bottom: 1px; padding-left: 2px;', 'padding: var(--v1);',
    'padding-top: 3px; padding-right: ; padding-bottom: ; padding-left: ;']],
  // Writing a logical property after a physical one it maps to moves it.
  order: [() => {
    const s = document.createElement('div').style;
    for (let i = 0; i < 9; i++) s.setProperty('--v' + i, '0');
    s.width = '1px'; s.inlineSize = '2px'; s.opacity = '1'; s.width = '3px'; s.opacity = '0';
    return [...s].slice(9).join() + s.cssText.slice(s.cssText.indexOf(' inline'));
  }, 'inline-size,opacity,width inline-size: 2px; opacity: 0; width: 3px;'],
  // Each write is one record, and one reaction, with the text before it.
  observers: [async () => {
    const seen = [];
    customElements.define('x-watch', class extends HTMLElement {
      static observedAttributes = ['style'];
      attributeChangedCallback(n, old, now) { seen.push(now); if (now === '--a: 1;') this.style.setProperty('--b', '2'); }
    });
    const e = document.body.appendChild(document.createElement('x-watch'));
    const watch = new MutationObserver(() => {});
    watch.observe(e, {attributes: true, attributeOldValue: true});
    e.style.setProperty('--a', '1'); e.style.setProperty('--c', '3');
    const reactions = [...seen]; e.style.color = 'bad colour';
    const found = [!!document.querySelector('[style*="--c"]'), !!document.querySelector('[style*="bad"]')];
    return [reactions, watch.takeRecords().map(r => r.oldValue), found];
  }, [['--a: 1;', '--a: 1; --b: 2;', '--a: 1; --b: 2; --c: 3;'], [null, '--a: 1;', '--a: 1; --b: 2;'], [true, false]]],
  // How a written attribute is read: what is plain and what needs a parser.
  attributes: [() => ['width:1px;color:RED', ' width : 1PX ;; COLOR:rgb(1,2,3) ! important', 'width:1px;width:bad;width',
    '--B: {x:y;z};color:red', 'font-family:"a;b:c";width:1px', 'width:calc(1px + (2px*3));--a:url(a;b)c;top:2px',
    'width:1px/*;*/;/*left:1px;*/top:2px', '{left:1px}top:1px;right:2px', 'width:1px !importantx;top:1px!important', '--1:2;-1:3;to\\p:4px',
    'width:1px) ;top:2px',
    '--a\ufeff:1;\u1680--b:2;top:3px'].map(t => {
    const e = document.createElement('div'); e.setAttribute('style', t); return e.style.cssText;
  }), ['width: 1px; color: red;', 'width: 1px; color: rgb(1, 2, 3) !important;', 'width: 1px;', '--B: {x:y;z}; color: red;',
    'font-family: "a;b:c"; width: 1px;', 'width: calc(7px); --a: url(a;b)c; top: 2px;', 'width: 1px; top: 2px;', 'right: 2px;',
    'top: 1px !important;', '--1: 2; top: 4px;', 'top: 2px;',
    '--a\ufeff: 1; top: 3px;']],
  transforms: [() => ['translate(1px,2px)', 'translate(0, -0px) rotate(0)', 'rotate(-12.123456789deg) scale(1.10, .5)',
    'translate3d(1px, 2%, 3px)', 'translateZ(3%)', 'translate3d(1px, 2px, 3%)', 'scale(1, 2, 3)', 'rotate(5)', 'translate(5)', 'translateX(1px, 2px)',
    'translate(1px 2px)', 'rotateX(5deg) scaleX(2) ', 'translate(1.23456789px)', 'rotate3d(1, 2, 3)', 'scale(-0)', 'TranslateX(1PX)'].map(t => {
    const s = document.createElement('div').style; s.transform = t; return s.transform;
  }), ['translate(1px, 2px)', 'translate(0px, 0px) rotate(0deg)', 'rotate(-12.1235deg) scale(1.1, 0.5)', 'translate3d(1px, 2%, 3px)',
    '', '', '', '', '', '', '', 'rotateX(5deg) scaleX(2)', 'translate(1.23457px)', '', 'scale(0)', 'translateX(1px)']],
  // The names of a computed style follow every change.
  computedNames: [() => {
    const sheet = document.head.appendChild(document.createElement('style'));
    sheet.textContent = '.on { --class: 1 }';
    const e = document.body.appendChild(document.createElement('div')), f = document.body.appendChild(document.createElement('div'));
    const all = getComputedStyle(e), other = getComputedStyle(f), seen = [], names = c => [...c].filter(n => n.startsWith('--')).join();
    const look = () => { const n = all.length; seen.push(names(all) + (all.item(n - 1) === all[n - 1] && all[n] === undefined && names(all) === names(all) ? '' : ' wrong')); };
    look(); e.style.setProperty('--own', '1'); look(); seen.push(names(other)); e.className = 'on'; look();
    e.style.removeProperty('--own'); look(); sheet.textContent = '.on { --other: 1 }'; look();
    sheet.sheet.cssRules[0].style.setProperty('--rule', '2'); look(); sheet.remove(); look();
    e.remove(); seen.push(all.length); document.body.append(e); look();
    return seen.map(n => typeof n === 'string' ? n.split(',').sort().join() : n);
  }, ['', '--own', '', '--class,--own', '--class', '--other', '--other,--rule', '', 0, '']],
  // Text after a sheet's last rule, and sheets that end too early.
  sheetEnds: [() => ['a{color:red}/*# x */', 'a{color:red', 'a{color:red/*', '@media all{a{color:red/* } */', 'a{content:"/*"}b{left:1px}/*', "a{content:'x",
    'a{width:calc(1px + (2px', 'a{color:red}/*', 'a{list-style-image:url(x'].map(t => {
    const s = document.head.appendChild(document.createElement('style')); s.textContent = t;
    const text = [...s.sheet.cssRules].map(r => r.cssText.replace(/\s+/g, ' ')).join(' '); s.remove(); return text;
  }), ['a { color: red; }', 'a { color: red; }', 'a { color: red; }', '@media all { a { color: red; } }', 'a { content: "/*"; } b { left: 1px; }',
    'a { content: "x"; }', 'a { width: calc(3px); }', 'a { color: red; }', 'a { list-style-image: url("x"); }']],
  // Addresses are relative to the sheet, but in a variable to who uses it.
  addresses: [async () => {
    const link = document.head.appendChild(document.createElement('link'));
    link.rel = 'stylesheet'; link.href = 'http://sheets.test/dir/s.css';
    await new Promise(done => { link.onload = link.onerror = done; });
    const e = document.body.appendChild(document.createElement('div')), at = (c, p) => { e.className = c; return getComputedStyle(e).getPropertyValue(p); };
    return [at('y', 'background-image'), at('y', '--v'), at('a:b', 'background-image'), at('w', '--u'), at('q', 'background-image')];
  }, ['url("http://sheets.test/dir/b.png")', 'url(v.png)', 'url("http://sheets.test/dir/c.png")', 'url(u.png)', 'url("http://sheets.test/dir/e.png")']],
};

// Each gives the time of a case and of similar work without the cost it is
// about, and how many times as long it may take. Before, it took at least
// twice that.
const growth = {
  manyVariables: [6, () => {
    const names = Array.from({length: 600}, (_, i) => '--v' + i);
    const set = size => { let s; names.forEach((n, i) => { if (i % size === 0) s = document.createElement('div').style; s.setProperty(n, i + 'px'); }); };
    return [() => set(600), () => set(20)];
  }],
  computedList: [.07, () => {
    const c = getComputedStyle(document.body), s = document.body.style;
    for (let i = 0; i < 200; i++) s.setProperty('--v' + i, '1');
    return [() => { for (let i = 0; i < 60; i++) c[i]; }, () => { for (let i = 0; i < 60; i++) { s.setProperty('--v0', i); c[i]; } }];
  }],
  transformWrites: [3, () => {
    let n = 0; const s = document.createElement('div').style;
    return [() => { for (let i = 0; i < 400; i++) s.transform = `translate(${++n}px, 7px) rotate(${n}deg)`; }, () => { for (let i = 0; i < 400; i++) s.left = ++n + 'px'; }];
  }],
  sheetComment: [5, () => {
    const rules = Array.from({length: 4000}, (_, i) => `.c${i}{display:flex;padding:${i}px;color:rgb(0,0,0)}`).join('');
    const add = end => { const s = document.createElement('style'); s.textContent = rules + end; document.head.append(s); document.body.offsetHeight; s.remove(); };
    let n = 0; return [() => add(`.d${++n}{}/*# sourceMappingURL=x.map */`), () => add(`.e${++n}{}`)];
  }],
  sheetVariable: [4, () => {
    const rules = Array.from({length: 4000}, (_, i) => `.c${i}{display:flex;padding:${i}px;color:rgb(0,0,0)}`).join('');
    const add = start => new Promise(done => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.onload = () => { l.remove(); done(); };
      l.href = URL.createObjectURL(new Blob([start + rules], {type: 'text/css'})); document.head.append(l); });
    let n = 0; const image = 'url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)';
    return [() => add(`.d${++n}{--v:${image}}`), () => add(`.e${++n}{background:${image}}`)];
  }],
};

let failed = 0;
try {
  let browser;
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  else {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const open = async () => {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body>');
    return page;
  };
  const report = async (name, run) => {
    try { await Promise.race([run(), delay(20000, null, {ref: false}).then(() => { throw new Error('the page never answered'); })]); console.log('ok  ', name); }
    catch (e) { failed++; console.log('FAIL', name, e.message); }
  };
  for (const [name, [run, expected]] of Object.entries(checks)) await report(name, async () => {
    const page = await open();
    if (name === 'addresses') await page.route('http://sheets.test/**', route => route.fulfill({contentType: 'text/css', headers: {'access-control-allow-origin': '*'},
      body: css}));
    assert.deepEqual(await page.evaluate(run), expected);
    await page.close();
  });
  if (!reference) await report('releaseDetachedStyle', async () => {
    const page = await open();
    await page.evaluate(() => {
      const el = document.body.appendChild(document.createElement('div'));
      window.detached = new WeakRef(el);
      void getComputedStyle(el).length;
      el.remove();
    });
    const session = await page.context().newCDPSession(page);
    await session.send('HeapProfiler.collectGarbage');
    assert.equal(await page.evaluate(() => window.detached.deref() === undefined), true);
    await page.close();
  });
  if (!reference) for (const [name, [limit, make]] of Object.entries(growth)) await report(name, async () => {
    const page = await open();
    const ratio = await page.evaluate(`(async () => {
      const [a, b] = (${make})(), times = [[], []];
      for (let i = 0; i < 6; i++) for (const [k, run] of [a, b].entries()) {
        const start = performance.now(); await run(); if (i) times[k].push(performance.now() - start);
      }
      const [x, y] = times.map(t => t.sort((p, q) => p - q)[2]);
      return x / y;
    })()`);
    await page.close();
    assert(ratio < limit, `took ${ratio.toFixed(2)} times as long, not under ${limit}`);
    console.log(`     ${ratio.toFixed(2)} of ${limit}`);
  });
  await browser.close();
} finally {
  if (host) {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  }
}
process.exit(failed ? 1 : 0);
