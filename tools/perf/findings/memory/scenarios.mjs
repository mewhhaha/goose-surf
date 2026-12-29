// Pages and scripts for life.mjs. All content is generated.
const words = 'order invoice customer shipment account payment pending settled region team release branch deploy review ticket priority owner status report weekly summary total average margin forecast budget quarter backlog'.split(' ');
const say = (i, n) => { let s = ''; for (let k = 0; k < n; k++) s += (k ? ' ' : '') + words[(i * 7 + k * 13 + (i * k) % 11) % words.length]; return s; };
const doc = (title, body, css = '') => `<!doctype html><html lang=en><head><meta charset=utf-8><title>${title}</title><style>body{font:14px sans-serif;margin:0}main{padding:12px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:4px 8px;text-align:left}.card{border:1px solid #ccc;border-radius:6px;padding:8px;margin:6px;display:inline-block;width:220px}.badge{background:#eef;padding:1px 6px;border-radius:8px}.nav a{margin-right:12px}${css}</style></head><body>${body}</body></html>`;
const next = 'new Promise(r => { const c = new MessageChannel; c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); })';
const shared = `const words = ${JSON.stringify(words)}; const say = ${say}; const m = document.getElementById('m');
window.go = async (a, b) => { for (let i = a; i < b; i++) { await act(i); m.offsetHeight; await ${next}; } };`;
const app = (title, act, body = '', css = '') => doc(title, `${body}<main id=m></main><script>${shared}${act}</script>`, css);

const pages = {
  // A single-page app that renders each view with innerHTML.
  spa: app('Orders', `const act = i => {
    if (i % 2) m.innerHTML = '<h1>Order ' + i + '</h1><p>' + say(i, 60) + '</p><dl>' + Array.from({length: 12}, (_, k) => '<dt>' + say(k, 1) + '</dt><dd class=badge>' + say(i + k, 4) + '</dd>').join('') + '</dl>';
    else m.innerHTML = '<table><tr><th>Id<th>Customer<th>Status<th>Total</tr>' + Array.from({length: 40}, (_, k) => '<tr data-id="' + (i * 40 + k) + '"><td>' + (i * 40 + k) + '</td><td><a href="#/order/' + (i * 40 + k) + '">' + say(i + k, 3) + '</a></td><td><span class=badge>' + say(k, 1) + '</span></td><td>' + ((i * k) % 997 / 7).toFixed(2) + '</td></tr>').join('') + '</table>';
    for (const e of m.querySelectorAll('tr[data-id]')) e.onclick = () => i;
    document.title = 'Order ' + i; };`),
  // Refreshes from JSON: tiles, a chart, a table.
  dashboard: app('Dashboard', `const act = async i => {
    const d = await (await fetch('/data?i=' + i)).json();
    document.getElementById('time').textContent = 'Updated ' + i;
    m.innerHTML = d.tiles.map(t => '<div class=card><b>' + t.name + '</b><div class=badge>' + t.value + '</div></div>').join('') +
      '<svg width=600 height=120><polyline fill=none stroke=blue points="' + d.series.map((v, k) => k * 5 + ',' + v).join(' ') + '"/></svg>' +
      '<table>' + d.rows.map(r => '<tr><td>' + r.name + '<td>' + r.text + '<td><div style="width:' + r.share + 'px;height:8px;background:#48c"></div></tr>').join('') + '</table>'; };`, '<div id=time></div>'),
  // Messages are appended and old ones removed. No innerHTML.
  chat: app('Chat', `const el = (t, c, x) => { const e = document.createElement(t); e.className = c; if (x) e.textContent = x; return e; };
    const act = i => { const d = el('div', 'msg'); d.dataset.id = 'm' + i; d.append(el('b', 'who', say(i % 9, 1)), el('span', 'text', i + ' ' + say(i, 8 + i % 30))); m.append(d); if (m.children.length > 200) m.firstChild.remove(); m.scrollTop = 1e9; };`, '', '#m{height:500px;overflow:auto}'),
  // A log view with coloured lines, each a piece of HTML.
  log: app('Log', `const act = i => { const q = ['error', 'warn ' + i % 50, 'id=' + i]; let t = new Date(1e12 + i * 1000).toISOString() + ' id=' + i + ' ' + say(i, 12); for (const w of q) t = t.replace(new RegExp(w, 'gi'), x => '<mark>' + x + '</mark>');
    m.insertAdjacentHTML('beforeend', '<div class=line>' + t + '</div>'); while (m.children.length > 500) m.firstChild.remove(); };`),
  // A form that a script fills again and again.
  form: app('Form', `m.innerHTML = '<form>' + Array.from({length: 8}, (_, k) => '<label>' + say(k, 1) + ' <input name=f' + k + '></label>').join('') + '<textarea rows=8 cols=60></textarea></form>';
    const act = i => { for (const e of m.querySelectorAll('input')) e.value = say(i, 3) + i; m.querySelector('textarea').value = i + say(i, 300); };`),
  // Custom elements with a shadow root and a style, as Lit or Stencil make them.
  components: app('Components', `customElements.define('x-row', class extends HTMLElement { constructor() { super(); this.attachShadow({mode: 'open'}); } connectedCallback() { this.shadowRoot.innerHTML = '<style>:host{display:block;padding:4px}b{color:#246}</style><b>' + this.getAttribute('name') + '</b> <slot></slot>'; } });
    const act = i => { m.replaceChildren(...Array.from({length: 20}, (_, k) => { const e = document.createElement('x-row'); e.setAttribute('name', say(i + k, 2)); e.textContent = say(k, 5) + i; return e; })); };`),
  // Sprite and image work.
  canvas: app('Canvas', `const act = i => { const c = document.createElement('canvas'); c.width = 400; c.height = 300; const g = c.getContext('2d'); g.fillStyle = 'hsl(' + i % 360 + ' 50% 50%)'; g.fillRect(0, 0, 400, 300); g.fillText('frame ' + i, 20, 20); const d = g.getImageData(0, 0, 400, 300); for (let k = 0; k < d.data.length; k += 400) d.data[k] = i; g.putImageData(d, 0, 0); m.replaceChildren(c); };`),
  // An advert frame of another site, replaced again and again.
  ads: app('News', `const act = i => new Promise(r => { const f = document.createElement('iframe'); f.src = location.origin.replace('127.0.0.1', 'localhost') + '/article?i=' + i; f.onload = () => r(); m.replaceChildren(f); });`),
  frames: app('News', `const act = i => new Promise(r => { const f = document.createElement('iframe'); f.src = '/article?i=' + i; f.onload = () => r(); m.replaceChildren(f); });`),
  // A large table drawn again from a string at each refresh: about 200 KB of HTML.
  report: app('Report', `const act = i => { m.innerHTML = '<table>' + Array.from({length: 1000}, (_, k) => '<tr class=r><td>' + k + '</td><td>' + say(k, 12) + '</td><td>' + (i + k) % 100 + '</td><td><span class=badge>' + say(k, 2) + '</span></td></tr>').join('') + '</table>'; };`),
  // A text area with 500,000 characters that a script sets again and again.
  editor: app('Editor', `m.innerHTML = '<textarea rows=20 cols=80></textarea>'; const body = say(1, 300).repeat(300).slice(0, 500000); const act = i => { m.firstChild.value = i + body; };`),
  // A live picture: a canvas turned into a data URL (about 90 KB) for an <img>.
  picture: app('Picture', `m.innerHTML = '<img>'; const c = document.createElement('canvas'); c.width = c.height = 150; const g = c.getContext('2d'); const d = g.createImageData(150, 150); const act = i => { let x = i + 1; for (let k = 0; k < d.data.length; k++) d.data[k] = k % 4 == 3 ? 255 : (x = x * 1103515245 + 12345 & 0x7fffffff) >> 16; g.putImageData(d, 0, 0); m.firstChild.src = c.toDataURL(); };`),
  objects: app('Work', `const act = i => { let s = 0; const a = []; for (let k = 0; k < 2000; k++) a.push({id: k, name: 'n' + k, at: [i, k]}); for (const o of a.filter(o => o.id % 3).map(o => ({...o, x: 1}))) s += o.x; return s; };`),
  buffers: app('Work', `const act = i => { const a = new Uint8Array(200000); a.fill(i); return new Blob([a.slice(0, 1000)]).size; };`),
  worker: app('Work', `const w = new Worker(URL.createObjectURL(new Blob(['onmessage = e => postMessage({n: e.data.n, rows: e.data.rows.map(r => ({...r, done: true}))})']))); const act = i => new Promise(r => { w.onmessage = r; w.postMessage({n: i, rows: Array.from({length: 100}, (_, k) => ({k, t: say(i + k, 5)}))}); });`),
};
const article = i => doc('Article ' + i, `<div class=nav>${Array.from({ length: 12 }, (_, k) => `<a href="/article?i=${i + k + 1}">${say(k, 1)}</a>`).join('')}</div><main><h1>${say(i, 6)}</h1>${Array.from({ length: 40 }, (_, k) => `<p>${say(i + k, 60)} <a href="/article?i=${i * 40 + k}">${say(k, 2)}</a></p>`).join('')}<table>${Array.from({ length: 50 }, (_, k) => `<tr><td>${k}<td>${say(i + k, 3)}<td><span class=badge>${say(k, 1)}</span></tr>`).join('')}</table></main><script>const all = [...document.querySelectorAll('a')].map(a => ({href: a.href, text: a.textContent})); window.state = {all, byText: new Map(all.map(a => [a.text, a]))};</script>`);
const cache = new Map;
export function serve(q, r) {
  const u = new URL(q.url, 'http://x'), i = +(u.searchParams.get('i') ?? 0), n = +(u.searchParams.get('n') ?? 10000), p = u.pathname.slice(1);
  r.setHeader('content-type', 'text/html; charset=utf-8');
  if (pages[p]) return r.end(pages[p]);
  if (p === 'article') return r.end(article(i));
  if (p === 'data') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify({ tiles: Array.from({ length: 12 }, (_, k) => ({ name: say(k, 2), value: (i * 31 + k * 17) % 1000 })), series: Array.from({ length: 120 }, (_, k) => 60 + Math.round(50 * Math.sin((i + k) / 9))), rows: Array.from({ length: 25 }, (_, k) => ({ name: say(k, 2), text: say(i + k, 6), share: (i * k) % 300 })) })); }
  if (p === 'blob') { r.setHeader('content-type', 'application/octet-stream'); return r.end(Buffer.alloc(n, i % 256)); }
  if (p === 'text') { r.setHeader('content-type', 'text/plain'); return r.end((i + ' ' + say(i, 50) + '\n').repeat(Math.ceil(n / 400)).slice(0, n)); }
  if (p === 'big') { const key = 'big' + n; if (!cache.has(key)) cache.set(key, doc('Big', `<main><table>${Array.from({ length: n }, (_, k) => `<tr class=r data-id=${k}><td>${k}<td><a href="/article?i=${k}">${say(k, 3)}</a><td><span class=badge>${say(k, 1)}</span><td>${(k * 7 % 997 / 7).toFixed(2)}</tr>`).join('')}</table></main>`)); return r.end(cache.get(key)); }
  r.statusCode = 404; r.end('');
}
// One long task each. The peak is sampled while it runs; what is left is read after it.
const tasks = {
  json: `const rows = Array.from({length: 200000}, (_, i) => ({id: i, name: 'customer ' + i, city: 'city ' + i % 500, total: i * 1.5, tags: ['a' + i % 7, 'b']})); const s = JSON.stringify(rows); window.n = JSON.parse(s).filter(r => r.id % 2).length`,
  html: `let s = '<table>'; for (let i = 0; i < 20000; i++) s += '<tr class=r data-id=' + i + '><td>' + i + '<td>' + 'order '.repeat(5) + i + '<td><b>x' + i % 90 + '</b></tr>'; document.body.innerHTML = s; window.n = document.body.offsetHeight; document.body.innerHTML = ''`,
  group: `const m = new Map; for (let i = 0; i < 1000000; i++) { const k = 'k' + i % 50000; m.set(k, (m.get(k) ?? []).concat(i % 9).slice(-5)); } window.n = m.size`,
  text: `let out = []; for (let i = 0; i < 300000; i++) out.push(('line ' + i + ' of the report').toUpperCase().split(' ').join('-')); window.n = out.join('\\n').length`,
  immutable: `let st = {items: []}; for (let i = 0; i < 4000; i++) st = {...st, items: [...st.items, {i, t: 'x' + i}]}; window.n = st.items.length`,
  pixels: `for (let k = 0; k < 30; k++) { const a = new Float32Array(1920 * 1080); for (let i = 0; i < a.length; i += 64) a[i] = i; window.n = new Uint8ClampedArray(a.buffer.slice(0)).length; }`,
};
const inPage = (what, n) => ({ what, n, start: e => e.page.goto(e.base + e.path0), run: (e, a, b) => e.page.evaluate(`go(${a}, ${b})`) });
export const scenarios = {};
const about = { spa: ['views of a single-page app', 3000], dashboard: ['refreshes from JSON', 2000], chat: ['messages, trimmed to 200', 10000], log: ['log lines with highlights, trimmed to 500', 10000], report: ['refreshes of a table of 1000 rows (200 KB of HTML)', 3000], picture: ['pictures set as a data URL', 600], editor: ['times a text area of 500,000 characters is set', 1500], form: ['times a form filled by script', 3000], components: ['lists of 20 elements with a shadow root', 1000], canvas: ['canvases of 400x300', 500], ads: ['frames of another site, one after the other', 200], frames: ['frames of the same site, one after the other', 400], objects: ['batches of 2000 small objects', 1500], buffers: ['buffers of 200 KB', 5000], worker: ['messages of 100 rows to a worker and back', 1000] };
for (const [k, [what, n]] of Object.entries(about)) scenarios[k] = { ...inPage(what, n), start: e => e.page.goto(e.base + k) };
Object.assign(scenarios, {
  clicks: { what: 'real clicks through the protocol on the single-page app', n: 1000, start: async e => { await e.page.goto(e.base + 'spa'); await e.page.evaluate(`{ let i = 0; const b = document.createElement('button'); b.id = 'next'; b.textContent = 'Next'; b.onclick = () => act(++i); document.body.prepend(b); }`); }, run: async (e, a, b) => { for (let i = a; i < b; i++) await e.page.click('#next'); } },
  crawlTab: { what: 'pages visited in one tab, with their text and links read', n: 400, run: async (e, a, b) => { for (let i = a; i < b; i++) { await e.page.goto(e.base + 'article?i=' + i); await e.page.evaluate(() => [document.body.innerText.length, [...document.links].map(a => a.href)]); } } },
  crawlTabs: { what: 'pages visited, each in a new tab', n: 300, own: true, run: async (e, a, b) => { for (let i = a; i < b; i++) { const p = await e.context.newPage(); await p.goto(e.base + 'article?i=' + i); await p.evaluate(() => document.body.innerText.length); await p.close(); } } },
  crawlContexts: { what: 'pages visited, each in a new context', n: 200, own: true, run: async (e, a, b) => { for (let i = a; i < b; i++) { const c = await e.browser.newContext(), p = await c.newPage(); await p.goto(e.base + 'article?i=' + i); await p.evaluate(() => document.body.innerText.length); await c.close(); } } },
  tabs: { what: 'tabs open at the same time', n: 40, own: true, run: async (e, a, b) => { e.open ??= []; for (let i = a; i < b; i++) { const p = await e.context.newPage(); await p.goto(e.base + 'article?i=' + i); e.open.push(p); } }, end: async e => { for (const p of e.open) await p.close(); } },
  big: { what: 'a table of --arg rows (10000), loaded again and again', n: 5, run: async (e, a, b) => { for (let i = a; i < b; i++) { await e.page.goto(e.base + 'big?n=' + (e.arg ?? 10000)); await e.page.evaluate('document.body.offsetHeight'); } }, end: async e => { await e.page.goto('about:blank'); } },
  bodies: { what: 'fetches of --arg bytes (100000) by the page', n: 1000, start: e => e.page.goto(e.base + 'article'), run: (e, a, b) => e.page.evaluate(`(async () => { for (let i = ${a}; i < ${b}; i++) await (await fetch('/text?n=${e.arg ?? 100000}&i=' + i)).text(); })()`) },
  console: { what: 'console messages', n: 20000, start: async e => { e.page.on('console', () => {}); await e.page.goto(e.base + 'article'); }, run: (e, a, b) => e.page.evaluate(`(async () => { for (let i = ${a}; i < ${b}; i++) { console.log('message ' + i, {i, text: 'x'.repeat(100)}); if (i % 50 == 0) await new Promise(r => setTimeout(r)); } })()`) },
  handles: { what: 'evaluate calls that return an object by value', n: 5000, start: e => e.page.goto(e.base + 'article'), run: async (e, a, b) => { for (let i = a; i < b; i++) await e.page.evaluate(i => ({ i, t: document.title + i, links: [...document.links].slice(0, 20).map(a => a.href + i) }), i); } },
  locators: { what: 'locator text and attribute reads', n: 3000, start: e => e.page.goto(e.base + 'article'), run: async (e, a, b) => { for (let i = a; i < b; i++) { await e.page.locator('tr').nth(i % 50).innerText(); await e.page.getByText(words[i % words.length]).first().getAttribute('href').catch(() => {}); } } },
  shots: { what: 'screenshots', n: 200, start: e => e.page.goto(e.base + 'article'), run: async (e, a, b) => { for (let i = a; i < b; i++) { await e.page.evaluate(i => { document.querySelector('h1').textContent = 'shot ' + i; }, i); await e.page.screenshot({ fullPage: i % 2 == 0 }); } } },
  task: { what: 'one long task, --arg ' + Object.keys(tasks).join('|'), n: 5, start: e => e.page.goto(e.base + 'article'), run: async (e, a, b) => { let peak = 0, on = true; const watch = (async () => { while (on) { peak = Math.max(peak, e.memory().page); await new Promise(r => setTimeout(r, 15)); } })(); let ms; for (let i = a; i < b; i++) ms = await e.page.evaluate(`(() => { const t = performance.now(); { ${tasks[e.arg]} } return performance.now() - t })()`); on = false; await watch; return `peak ${peak.toFixed(0)} MiB, task ${ms.toFixed(0)} ms`; } },
  bigTicker: { what: 'updates of one small part of a page with --arg rows (20000)', n: 2000, start: async e => { await e.page.goto(e.base + 'big?n=' + (e.arg ?? 20000)); await e.page.evaluate(`{ const words = ${JSON.stringify(words)}; const say = ${say}; const m = document.createElement('div'); m.style = 'position:fixed;top:0;height:200px;width:600px;overflow:hidden;contain:strict'; document.body.prepend(m); window.gaps = []; window.go = async (a, b) => { gaps = []; let was = performance.now(); for (let i = a; i < b; i++) { m.innerHTML = '<ul>' + Array.from({length: 20}, (_, k) => '<li data-id=' + (i + k) + '>' + say(i + k, 12) + '</li>').join('') + '</ul>'; await new Promise(r => { const c = new MessageChannel; c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); }); const now = performance.now(); gaps.push(now - was); was = now; } gaps.sort((a, b) => a - b); return 'median ' + gaps[gaps.length >> 1].toFixed(2) + ' ms, longest ' + gaps.at(-1).toFixed(0) + ' ms, over 16 ms: ' + gaps.filter(g => g > 16).length; }; }`); }, run: (e, a, b) => e.page.evaluate(`go(${a}, ${b})`) },
  keep: { what: 'MiB of text and objects that a page keeps, until it stops', n: 3000, start: e => e.page.goto(e.base + 'article'), run: async (e, a, b) => e.page.evaluate(`(() => { window.kept ??= []; for (let i = ${a}; i < ${b}; i++) { const s = []; for (let k = 0; k < 8192; k++) s.push({i, k, v: i * k}); kept.push(s); } return kept.length })()`) },
});
