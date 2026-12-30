// Repros for findings.json. Each case runs in the ordinary build and in Chromium; every number is a median.
//   node tools/perf/findings/dom/repro.mjs CASE... [--only goose|chromium] [--out DIR]
// DIR is the out/ of another build, to compare a change. Without a case it lists them. Needs: npm ci --prefix test/launchers
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'test/launchers/package.json')('playwright-core');
const names = [], opts = { out: root + 'out' };
for (let i = 2; i < process.argv.length; i++) { const a = process.argv[i]; if (a.startsWith('--')) opts[a.slice(2)] = process.argv[++i]; else names.push(a); }
opts.out = resolve(opts.out);

const EMPTY = '<!doctype html><body><div id=h></div>';
// In the page: med(run, times) is a median in ms, tick() waits for a new task.
const helpers = `
  globalThis.med = async (f, k = 7) => { const t = []; for (let i = 0; i < k; i++) t.push(await f(i)); return t.sort((a, b) => a - b)[k >> 1]; };
  globalThis.clock = f => { const s = performance.now(); f(); return performance.now() - s; };
  // ns per call; repeats until 4 ms have passed
  globalThis.per = (f, n) => med(() => { const s = performance.now(); let k = 0; do { f(); k++; } while (performance.now() - s < 4); return (performance.now() - s) * 1e6 / k / n; });
  globalThis.tick = () => new Promise(r => setTimeout(r, 0));
  globalThis.build = n => { const b = document.createElement('div'); for (let i = 0; i < n; i++) { const p = document.createElement('p'); p.className = 'a'; p.setAttribute('data-x', '1'); p.textContent = 't'; b.appendChild(p); } return b; };`;
const rows = n => '<!doctype html><title>Orders</title><main><h1>Orders</h1><label>Search <input name=q></label><table><tbody>' +
  Array.from({ length: n }, (_, i) => `<tr data-testid="row-${i}"><td>#${1000 + i}</td><td>Customer ${i}</td><td>${(i * 3.5).toFixed(2)}</td><td><button aria-label="Open ${i}">Open</button></td></tr>`).join('') + '</tbody></table></main>';
const bubble = async () => {
  const out = {};
  for (const depth of [10, 20, 40, 80, 160]) {
    let e = document.body; for (let i = 2; i < depth; i++) e = e.appendChild(document.createElement('div'));
    out['depth ' + depth] = await med(() => clock(() => { for (let i = 0; i < 20; i++) e.dispatchEvent(new Event('zz', { bubbles: true })); }) * 50);
    document.body.replaceChildren();
  }
  return out;
};
// What a page may do once, anywhere, before it builds its DOM.
const ONCE = {
  'nothing': '', 'template.innerHTML': "document.createElement('template').innerHTML='<p>x'", 'createHTMLDocument': "document.implementation.createHTMLDocument('')",
  'DOMParser': "new DOMParser().parseFromString('<p>','text/html')", 'attachShadow': "document.createElement('div').attachShadow({mode:'open'})",
  'customElements.define': "customElements.define('x-a',class extends HTMLElement{})", 'createRange, kept': 'globalThis.r=document.createRange()',
  'createNodeIterator, kept': 'globalThis.r=document.createNodeIterator(document)',
};
const latch = once => async (page, fresh) => {
  const out = {};
  for (const [name, js] of Object.entries(once)) {
    const p = await fresh(EMPTY);
    out[name] = await p.evaluate(async js => { (0, eval)(js); return med(() => clock(() => build(300)) * 1000 / 300, 9); }, js);
    await p.close();
  }
  return out;
};

const cases = {
  latch: { unit: 'us per element built (create, className, setAttribute, textContent, append), after one call', run: latch(ONCE) },
  iframe: { unit: 'us per element built, with and without an iframe in the page', run: latch({ 'no iframe': '', 'an empty iframe': "document.body.append(document.createElement('iframe'))" }) },
  observer: { unit: 'us per element built detached; each build in a task of its own', page: EMPTY, run: async () => {
    const out = {}, h = document.querySelector('#h');
    for (const [name, on] of [['no observer', null], ['on document', document], ['on body', document.body], ['on the container', h]]) {
      const m = new MutationObserver(() => {}); if (on) m.observe(on, { childList: true, subtree: true });
      for (const n of [250, 500, 1000]) out[name + ', n=' + n] = await med(async () => { await tick(); let b; const t = clock(() => { b = build(n); }); h.append(b); await tick(); h.replaceChildren(); return t * 1000 / n; }, 9);
      out[name + ', after a remove() in the same task'] = await med(async () => { await tick(); const x = document.createElement('i'); h.append(x); x.remove(); return clock(() => build(500)) * 2; }, 9);
      m.disconnect();
    }
    return out;
  } },
  members: { unit: 'ns per call, loop included', page: '<!doctype html><main>' + '<i id=a class="x y" role=button data-id=3 style="color:red">t</i>'.repeat(200), run: async () => {
    const out = {}, all = [...document.querySelectorAll('i')]; globalThis.sink = 0;
    for (const x of ['1', "getAttribute('role')", "hasAttribute('role')", 'parentElement', 'ownerDocument', 'id', 'className', 'nextElementSibling', 'firstElementChild', 'localName', 'contains(e)', 'getRootNode()', 'firstChild.nodeValue', 'namespaceURI', 'childNodes', 'nodeType', 'tagName']) {
      const f = Function('all', 'for (let i = 0; i < all.length; i++) { const e = all[i]; if (' + (x === '1' ? 'e' : 'e.' + x) + ') sink++; }');
      out[x === '1' ? '(the loop)' : 'e.' + x] = await per(() => f(all), all.length);
    }
    for (const x of ['body', 'documentElement', 'head', 'defaultView', 'activeElement']) { const f = Function('for (let i = 0; i < 200; i++) if (document.' + x + ') sink++;'); out['document.' + x] = await per(f, 200); }
    return out;
  } },
  wrappers: { unit: 'ns per call, loop included', page: '<!doctype html><main>' + '<i id=a class="x y" data-id=3 style="color:red">t</i>'.repeat(200), run: async () => {
    const out = {}, all = [...document.querySelectorAll('i')]; globalThis.sink = 0;
    for (const x of ["e.matches('.x')", "e.closest('main')", "e.querySelector('b')", "document.querySelector('#a')", "document.getElementById('a')", "e.classList.contains('x')", "e.classList.toggle('z')", 'e.dataset.id', 'e.style.color', 'e.attributes[0].value', 'getComputedStyle(e).display', 'e.getBoundingClientRect().left', "e.getElementsByTagName('b').length", 'e.checkVisibility()', 'e.compareDocumentPosition(document.body)', 'e.innerHTML = "<b>1</b><i>2</i>"']) {
      const f = Function('all', 'for (let i = 0; i < all.length; i++) { const e = all[i]; if (' + x + ') sink++; }');
      out[x] = await per(() => f(all), all.length);
    }
    return out;
  } },
  searches: { unit: 'ms, 200 table rows', run: async (_, fresh) => {
    const p = await fresh(rows(200)), out = {};
    const med = async f => { const t = []; await f(0); for (let i = 1; i <= 5; i++) { const s = performance.now(); await f(i); t.push(performance.now() - s); } return t.sort((a, b) => a - b)[2]; };
    const five = f => async () => { for (let i = 0; i < 5; i++) await f(i); };
    out['5 getByRole(button, name).count()'] = await med(five(i => p.getByRole('button', { name: 'Open ' + i, exact: true }).count()));
    out['5 getByText().count()'] = await med(five(i => p.getByText('Customer ' + i, { exact: true }).count()));
    out['5 getByLabel().count()'] = await med(five(() => p.getByLabel('Search').count()));
    out['5 getByTestId().count()'] = await med(five(i => p.getByTestId('row-' + i).count()));
    out['3 getByRole().click()'] = await med(async () => { for (let i = 0; i < 3; i++) await p.getByRole('button', { name: 'Open ' + i, exact: true }).click(); });
    out['ariaSnapshot()'] = await med(() => p.locator('body').ariaSnapshot());
    await p.close(); return out;
  } },
  dispatch: { unit: 'us per dispatchEvent of a bubbling event that nobody listens for', page: EMPTY, run: bubble },
  nth: { unit: 'ms, n=500, 1000, 2000 parents', page: EMPTY, run: async () => {
    const out = {}, h = document.querySelector('#h');
    const css = { 'style a table: tr:nth-child(even), td:first-child': ['tr:nth-child(even){background:#eee}td:first-child{font-weight:bold}', '<tr><td>a</td><td>b</td></tr>', 'table'], 'style a table: tr:nth-child(even) alone': ['tr:nth-child(even){background:#eee}', '<tr><td>a</td><td>b</td></tr>', 'table'], 'style a list: li:first-child, a:first-child': ['li:first-child{color:red}a:first-child{color:blue}', '<li><a>a</a></li>', 'ul'] };
    for (const k in css) for (const n of [500, 1000, 2000]) {
      const [text, row, tag] = css[k], st = document.createElement('style'); st.textContent = text; document.head.append(st);
      const html = `<${tag}>${row.repeat(n)}</${tag}>`;
      out[k + ', n=' + n] = await med(() => { h.innerHTML = ''; h.offsetHeight; h.innerHTML = html; return clock(() => h.offsetHeight); });
      st.remove();
    }
    for (const q of [':first-child', ':nth-child(odd)']) for (const n of [500, 1000, 2000]) { h.innerHTML = '<li><a>a</a></li>'.repeat(n); out[`querySelectorAll('${q}'), n=` + n] = await med(() => clock(() => { for (let i = 0; i < 5; i++) h.querySelectorAll(q); }) / 5); }
    return out;
  } },
  touched: { unit: 'ns per setAttribute', page: EMPTY, run: async () => {
    const out = {}, e = document.createElement('div'), f = () => { for (let i = 0; i < 200; i++) e.setAttribute('data-id', '1'); };
    out['new element'] = await per(f, 200);
    for (const x of ['childNodes', 'classList', 'dataset']) { const d = document.createElement('div'); d[x]; out['after reading .' + x] = await per(() => { for (let i = 0; i < 200; i++) d.setAttribute('data-id', '1'); }, 200); }
    return out;
  } },
  lists: { unit: 'ms, n=100, 200, 400', page: EMPTY, run: async () => {
    const out = {}, h = document.querySelector('#h');
    for (const n of [100, 200, 400]) {
      const fs = Array.from({ length: n }, () => () => {});
      out['add and remove n listeners on one target, n=' + n] = await med(() => clock(() => { for (const f of fs) h.addEventListener('q', f); for (const f of fs) h.removeEventListener('q', f); }));
    }
    for (const n of [100, 200, 400]) out['Range.deleteContents over n children, n=' + n] = await med(() => { h.innerHTML = '<p>a</p>'.repeat(n); const r = document.createRange(); r.selectNodeContents(h); return clock(() => r.deleteContents()); });
    for (const n of [100, 200, 400]) out['n MutationObservers, each on its own element, n=' + n] = await med(() => { h.innerHTML = '<p>a</p>'.repeat(n); const o = []; const t = clock(() => { for (const e of h.children) { const m = new MutationObserver(() => {}); m.observe(e, { attributes: true }); o.push(m); } }); for (const m of o) m.disconnect(); return t; });
    for (const n of [50, 100, 200]) { h.innerHTML = ''; for (let i = 0; i < n; i++) h.setAttribute('data-k' + i, i); out['Object.keys(dataset) with n names, n=' + n] = await med(() => clock(() => Object.keys(h.dataset))); for (let i = 0; i < n; i++) h.removeAttribute('data-k' + i); }
    return out;
  } },
  words: { unit: 'ms for 20 x getSelection().modify("move", "forward", "word") in a short paragraph', page: EMPTY, run: async () => {
    const out = {}, h = document.querySelector('#h');
    for (const n of [0, 500, 1000, 2000]) {
      h.innerHTML = '<p>' + 'some words here '.repeat(20) + '</p>' + '<p>other</p>'.repeat(n);
      const s = getSelection(); out[n + ' other paragraphs'] = await med(() => { s.collapse(h.firstChild.firstChild, 0); return clock(() => { for (let i = 0; i < 20; i++) s.modify('move', 'forward', 'word'); }); }, 5);
    }
    return out;
  } },
};

if (!names.length || names.some(n => !cases[n])) { console.log('cases:', Object.keys(cases).join(' ')); process.exit(names.length ? 1 : 0); }
const got = {}, engines = opts.only ? [opts.only] : ['goose', 'chromium'];
for (const engine of engines) {
  const env = { ...process.env, KS_ENGINE: opts.out + '/ks-engine', KS_ASSETS: opts.out + '/assets' };
  const b = await chromium.launch(engine === 'goose' ? { executablePath: opts.out + '/ks-serve', env } : { executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  const fresh = async html => { const p = await b.newPage(); await p.setContent(html); await p.evaluate(helpers); return p; };
  for (const name of names) {
    const c = cases[name]; let r;
    if (c.page) { const p = await fresh(c.page); r = await p.evaluate(c.run); await p.close(); } else r = await c.run(null, fresh);
    for (const k in r) ((got[name] ||= {})[k] ||= {})[engine] = r[k];
  }
  await b.close();
}
const show = x => x === undefined ? '' : x.toFixed(x < 10 ? 2 : x < 100 ? 1 : 0);
for (const name of names) {
  console.log(`\n${name}: ${cases[name].unit}\n${''.padEnd(58)}${engines.map(e => e.padStart(10)).join('')}`);
  for (const k in got[name]) console.log(k.padEnd(58) + engines.map(e => show(got[name][k][e]).padStart(10)).join(''));
}
process.exit();
