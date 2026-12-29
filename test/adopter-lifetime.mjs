// A component with adopted style sheets goes once the page has dropped it, and
// until then every change of its sheets reaches it, also while it is out of the
// page. Random changes are checked against a model that has only numbers.
// KS_HOST names a native host, without it the Node host runs, and with KS_REAL
// Chromium does. KS_SEED and KS_ROUNDS change the random part.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const real = !!process.env.KS_REAL, native = process.env.KS_HOST;
const seed = +(process.env.KS_SEED || 1), rounds = +(process.env.KS_ROUNDS || 25);

const inPage = seed => {
  let x = seed;
  const random = n => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return (x >>> 7) % n; };
  // Sheet number i sets --s to its number and --v to its version, so the last
  // sheet of a list wins and says which text of it is in use.
  const text = (i, v) => `b { --s: ${i}; --v: ${v} } i { --only${i}: ${v} }`;
  const worlds = [], moved = [];
  const world = win => {
    const sheets = Array.from({length: 5}, (_, i) => {
      const s = new win.CSSStyleSheet();
      s.replaceSync(text(i, 0));
      return {s, i, v: 0, off: false};
    });
    worlds.push({win, sheets, live: []});
  };
  world(window);
  const frame = document.body.appendChild(document.createElement('iframe'));
  world(frame.contentWindow);
  const add = w => {
    const host = w.win.document.createElement('div'), root = host.attachShadow({mode: 'closed'});
    root.innerHTML = '<b>x</b><i>y</i>';
    const c = {b: root.firstChild, list: [], at: w};
    // A model of what holds it: the root, the host, or only a node inside.
    c.held = [root, host, null][random(3)];
    if (random(3)) w.win.document.body.append(host);
    adopt(c, root);
    w.live.push(c);
  };
  const rootOf = c => c.b.getRootNode(), hostOf = c => rootOf(c).host;
  const adopt = (c, root) => {
    const n = random(4), to = root.adoptedStyleSheets, all = c.at.sheets;
    const list = Array.from({length: n}, () => all[random(all.length)]);
    switch (random(3)) {
      case 0: root.adoptedStyleSheets = list.map(e => e.s); c.list = list; break;
      case 1: to.push(...list.map(e => e.s)); c.list = [...c.list, ...list]; break;
      case 2: to.reverse(); c.list = [...c.list].reverse(); break;
    }
  };
  const verify = c => {
    const host = hostOf(c), out = !host.isConnected, {win} = c.at;
    if (out) win.document.body.append(host);
    const on = c.list.filter(e => !e.off), last = on.at(-1), style = win.getComputedStyle(c.b);
    const got = style.getPropertyValue('--s') + '/' + style.getPropertyValue('--v'), want = last ? last.i + '/' + last.v : '/';
    if (got !== want) throw Error(`${got} instead of ${want}, ${out ? 'was out' : 'was in'}, frame ${worlds.indexOf(c.at)}`);
    const inner = win.getComputedStyle(c.b.nextSibling);
    for (const e of c.at.sheets) {
      const got = inner.getPropertyValue('--only' + e.i), want = on.includes(e) ? String(e.v) : '';
      if (got !== want) throw Error(`sheet ${e.i}: ${got} instead of ${want}`);
    }
    if (out) host.remove();
  };
  window.step = n => {
    for (let k = 0; k < n; k++) {
      const w = worlds[random(2)], c = w.live[random(w.live.length || 1)], e = w.sheets[random(w.sheets.length)];
      const what = random(8);
      if (what < 2 || !c) add(w);
      else if (what === 2) adopt(c, rootOf(c));
      else if (what === 3) { const h = hostOf(c); if (h.isConnected) h.remove(); else w.win.document.body.append(h); }
      else if (what === 4) { e.v++; if (random(2)) e.s.replaceSync(text(e.i, e.v)); else { e.s.cssRules[0].style.setProperty('--v', e.v); e.s.cssRules[1].style.setProperty('--only' + e.i, e.v); } }
      else if (what === 5) { e.off = !e.off; e.s.disabled = e.off; }
      else if (what === 6) { hostOf(c).remove(); w.live.splice(w.live.indexOf(c), 1); }
      // To the other frame, where the old sheets stay behind and new ones apply.
      // Only at once: later changes of those don't reach it yet.
      else {
        const other = worlds[1 - worlds.indexOf(w)];
        other.win.document.body.append(hostOf(c));
        w.live.splice(w.live.indexOf(c), 1);
        moved.push(c);
        c.at = other; c.list = [];
        verify(c);
        adopt(c, rootOf(c));
        verify(c);
      }
    }
  };
  window.check = () => { for (const w of worlds) w.live.forEach(verify); };

  // Many components that share two sheets.
  const shared = [0, 1].map(() => new CSSStyleSheet());
  let many = [];
  window.crowd = n => {
    shared[0].replaceSync('b { --c: 0 }');
    shared[1].replaceSync('b { --d: 0 }');
    const box = document.body.appendChild(document.createElement('section'));
    for (let i = 0; i < n; i++) {
      const root = box.appendChild(document.createElement('div')).attachShadow({mode: 'open'});
      root.innerHTML = '<b></b>';
      root.adoptedStyleSheets = shared;
      many.push(root.firstChild);
    }
  };
  // Two of three go for good, and one of three stays out of the page.
  window.thin = () => { document.querySelector('section').remove(); many = many.filter((_, i) => i % 3 === 0); };
  window.change = v => {
    shared[0].replaceSync(`b { --c: ${v} }`);
    shared[1].replaceSync(`b { --d: ${v} }`);
    const box = document.body.appendChild(document.createElement('section'));
    for (const b of many) box.append(b.getRootNode().host);
    const wrong = many.filter(b => { const s = getComputedStyle(b); return s.getPropertyValue('--c') !== String(v) || s.getPropertyValue('--d') !== String(v); }).length;
    box.remove();
    return [many.length, wrong];
  };

  const sheet = new CSSStyleSheet();
  sheet.replaceSync('p { color: red }');
  window.show = n => {
    const box = document.body.appendChild(document.createElement('main'));
    for (let i = 0; i < n; i++) {
      const root = box.appendChild(document.createElement('div')).attachShadow({mode: 'open'});
      root.innerHTML = '<p>1</p><p>2</p><p>3</p><p>4</p>';
      root.adoptedStyleSheets = [sheet];
    }
    box.offsetHeight;
    box.remove();
  };
};

const host = !real && spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
let browser;
try {
  if (real) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else browser = await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
  const collect = () => cdp.send('HeapProfiler.collectGarbage');
  await page.route('http://sheets.test/**', route => route.fulfill({contentType: 'text/html', body: '<!doctype html><body>'}));
  await page.goto('http://sheets.test/one/page');
  await page.evaluate(inPage, seed);
  for (let i = 0; i < rounds; i++) {
    await page.evaluate(n => step(n), 30);
    if (i % 3) await collect();
    // The next change writes out the sheets of all roots again.
    if (i % 5 === 4) await page.evaluate(i => history.pushState(null, '', `/${i}/page`), i);
    await page.evaluate(() => check());
  }
  console.log(`ok   changes reach every component that is still there (seed ${seed})`);

  await page.evaluate(() => crowd(3000));
  assert.deepEqual(await page.evaluate(() => { thin(); return change(1); }), [1000, 0]);
  await collect();
  assert.deepEqual(await page.evaluate(() => change(2)), [1000, 0]);
  console.log('ok   shared sheets change after most components are gone');

  // The document's own list, and a page with its own idea of weak references.
  await page.evaluate(() => {
    WeakRef.prototype.deref = () => undefined;
    window.own = new CSSStyleSheet();
    own.replaceSync('body { --own: 1 }');
    document.adoptedStyleSheets = [own];
  });
  for (let i = 2; i < 5; i++) {
    await collect();
    assert.equal(await page.evaluate(i => { own.replaceSync(`body { --own: ${i} }`); return getComputedStyle(document.body).getPropertyValue('--own'); }, i), String(i));
  }
  console.log('ok   sheets of the document');

  if (!real) {
    const targetId = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
    const nodes = async () => { await collect(); await collect(); return (await cdp.send('Kitesurf.getMemoryStats', {targetId})).domNodes; };
    // 100 components of 10 nodes each time.
    await page.evaluate(() => show(100));
    const before = await nodes();
    for (let i = 0; i < 20; i++) await page.evaluate(() => show(100));
    const grown = await nodes() - before;
    assert.ok(grown < 1000, `${grown} nodes of 2,000 removed components are left`);
    console.log(`ok   removed components go (${grown} more nodes)`);
  }
} finally {
  if (real) await browser?.close();
  else { host.kill(); await exited; }
}
process.exit();
