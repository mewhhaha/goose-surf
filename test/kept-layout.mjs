// A change lays out the boxes that it reaches and keeps the others. What the
// page then says and shows has to be what a layout from scratch gives: small
// pages with one change each, random pages with many. KS_HOST names a native
// host; without it the Node host runs. --seed 100 --pages 50 tries other pages.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';

const {values: opt} = parseArgs({options: {seed: {type: 'string', default: '1'}, pages: {type: 'string', default: '60'}}});
const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const text = 'some words that take more than one line';
const flex = '<div style="display:flex"><p>a</p><p>b</p></div>';   // always a full layout before
// The changes are made one after the other. t is the element with that id.
const cases = {
  'text beside others': [`${flex}<div style="display:flex"><p id=t>a</p><p>${text}</p></div>`, 't.textContent="longer text"', 't.textContent="b"'],
  'margins that meet through a kept box': [`${flex}<div><p id=t style="margin:9px 0">a</p><div><p style="margin:20px 0">b</p></div><div style="margin:30px 0"></div><p>c</p></div>`, 't.style.marginBottom="40px"', 't.style.marginBottom="0"', 't.textContent=""'],
  'floats beside kept boxes': [`${flex}<div style="width:200px"><i id=t style="float:left;width:50px;height:20px"></i><p>${text}</p><p>${text}</p></div>`, 't.style.height="70px"', 't.style.width="90px"', 't.style.float="right"'],
  'items numbered after a kept one': [`${flex}<ol><li id=t>a</li><li>b<ol><li>c</ol></li><li style="list-style-position:inside">d</li><li>e</li></ol>`, 't.before(document.createElement("li"))', 't.value=98', 't.remove()'],
  'items after a list that stays': [`${flex}<div><p id=t>a</p><ol><li>a<li>b<li>c</ol><section style="display:list-item;list-style:inside upper-roman;width:min-content"></section></div>`, 't.textContent="b"', 't.append("c")'],
  'items after two lists that stay': [`${flex}<div><p id=t>a</p><ol><li>a</ol><ol><li>a<li>b<li>c</ol><section style="display:list-item;list-style:inside upper-roman;width:min-content"></section></div>`, 't.textContent="b"', 't.append("c")'],
  'an item in an item that is no list': [`${flex}<ol style="list-style:inside decimal"><li>a<p id=t>a</p><b style="display:list-item">b</b></li><li>c</li><li id=u>d</li></ol>`, 't.textContent="b"', 'u.textContent="e"', 'u.previousSibling.before(document.createElement("li"))'],
  'counters and quotes': [`<style>b{counter-increment:n}b::after{content:counter(n)}q q::before{content:open-quote}</style>${flex}<p><b id=t>a</b></p><p><b>b</b></p><q>a<q>b</q></q>`, 't.after(document.createElement("b"))', 't.remove()'],
  'a marker that counts': [`<style>body{counter-reset:n}li::marker{counter-set:n 77}b::after{content:counter(n)}</style>${flex}<p id=t>a</p><div><ul><li>a</li></ul></div><p><b>c</b></p>`, 't.textContent="b"', 't.append("c")'],
  'pseudo-elements that come and go': [`<style>i::before,i::after{content:"";display:inline-block;width:10px;height:4px}i::after{width:20%}</style><style id=t></style>${flex}<p>${'<i></i>'.repeat(9)}</p>`, 't.textContent="i::before,i::after{width:50px}"', 't.textContent="i::before{content:none;width:30px}"', 't.textContent="i{padding:1px}"'],
  'percent of a height': [`${flex}<div id=t style="height:100px;display:grid"><div><div style="height:50%">a</div></div></div>`, 't.style.height="60px"', 't.style.height="auto"'],
  'percent margins in another width': [`${flex}<div id=t style="width:300px"><div><p style="margin:10%;padding:5%">a</p></div></div>`, 't.style.width="200px"'],
  'positioned in a kept box': [`${flex}<div id=t style="position:relative;height:90px"><div><b style="position:absolute;bottom:0;right:10%">a</b></div></div>`, 't.style.height="50px"', 't.style.position="static"', 't.style.transform="translate(3px)"'],
  'baselines': ['<div style="display:flex;align-items:baseline"><p id=t>a</p><div><p style="margin:9px">b</p></div><div style="font-size:30px">c</div></div>', 't.style.fontSize="50px"', 't.style.paddingTop="30px"'],
  'table around kept boxes': [`<table><tr><td id=t>a<td><table><tr><td>${text}<td>b</table><tr><td><div>${text}</div><td>c</table>`, 't.textContent="supercalifragilistic"', 't.colSpan=2', 't.style.height="90px"'],
  'cells of kept rows': [`${flex}<style>td{padding:3%;height:40px}</style><table style="width:300px"><tr><td id=t>a<td rowspan=2 style="vertical-align:bottom">${text}<tr><td>b<tr><td colspan=2><p>${text}</p></table>`,
    't.textContent="supercalifragilistic"', 't.textContent="b"', 't.style.verticalAlign="top"', 't.parentNode.parentNode.append(t.parentNode)', 't.rowSpan=3', 't.style.width="70%"', 't.remove()'],
  'borders that cells share': [`${flex}<table id=t style="border-collapse:collapse"><tr><td id=u>a<td>b<tbody><tr style="border:3px solid"><td>${text}<td>c</table>`,
    'u.style.border="9px solid red"', 'u.textContent="ab"', 't.style.borderCollapse="separate"', 't.style.borderCollapse="collapse"', 'u.style.borderStyle="hidden"', 't.rows[1].style.border="0"'],
  'columns and rows that are not there': [`${flex}<table><col><col id=t><tr><td>a<td>${text}<td id=u>c<tr><td colspan=2>d e f<td>g</table>`,
    't.style.visibility="collapse"', 'u.textContent="longer"', 't.style.visibility=""', 'u.parentNode.style.visibility="collapse"', 'u.textContent="c"'],
  'shares of the height of a cell': [`${flex}<table id=t style="height:200px"><tr><td><div style="height:50%;overflow:auto">${text.repeat(9)}</div><td id=u>b<tr><td>c<td><img style="height:100%;width:9px"></table>`,
    'u.textContent="longer"', 't.style.height="90px"', 'u.style.height="80%"', 't.style.height=""', 'u.innerHTML="a<br>b<br>c"'],
  'a cell measured after it is laid out': [`${flex}<div style="display:flex;flex-direction:column;width:200px"><div style="display:flex"><table style="height:300px"><tr><td><p style="margin:0 10%;width:300px">a</p><td id=t>b</table></div></div>`, 't.textContent="longer"', 't.style.padding="5%"'],
  'a legend that grows': ['<div style="display:flex"><fieldset><legend id=t>a</legend><p>b</p></fieldset></div>', 't.style.fontSize="40px"', 't.textContent=""'],
  'scrollers': [`${flex}<div style="overflow:auto;height:60px"><p id=t>a</p><div style="overflow:auto;height:40px">${text.repeat(9)}</div></div>`, 't.style.height="99px"', 't.parentNode.scrollTop=30', 't.style.width="2000px"', 't.remove()'],
  'below a line clamp': [`${flex}<div style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden"><p id=t>a</p><div><p>b</p><p>c</p></div><div style="padding:5px">d</div></div>`, 't.innerHTML="a<br>b<br>c"', 't.textContent="a"'],
  'columns come and go': [`${flex}<div id=t><p>${text}</p><p>b</p></div><p>c</p>`, 't.style.columns=2', 't.append("d")', 't.style.columns="auto"'],
  'writing modes': [`${flex}<div id=t style="height:90px"><p>${text}</p></div><p>c</p>`, 't.style.writingMode="vertical-rl"', 't.append("d")', 't.style.writingMode=""'],
  'sticky': [`${flex}<div style="height:80px;overflow:auto"><div style="display:flex;position:sticky;top:0"><p>head</p></div><p id=t style="height:300px">b</p></div>`, 't.parentNode.scrollTop=50', 't.style.height="500px"'],
  'slots': [`${flex}<div id=t><b>a</b><i slot=s>b</i></div>`, 't.attachShadow({mode:"open"}).innerHTML="<p><slot name=s></slot></p><div style=display:flex><slot>none</slot></div>"', 't.firstChild.slot="s"', 't.lastChild.textContent="c"', 't.firstChild.remove()'],
  'form controls': [`${flex}<p><input id=t value=a> <textarea id=u>b</textarea> <select id=s><option>a<option>a longer one</select></p><p>c</p>`, 't.value="bb"', 'u.value="c\\n".repeat(9)', 's.options[0].text="the longest of them"'],
  'details': [`${flex}<details id=t><summary>a</summary><div style="display:flex"><p>b</p></div></details><p>c</p>`, 't.open=true', 't.lastChild.append("d")', 't.open=false'],
  'a share of a height in a measured grid': [`${flex}<div style="display:flex">${text} ${text} ${text}<table><tr><th><div style="display:grid;height:70px"><table><tr><td style="height:100%">a</table><p style="padding:2%">${text} ${text}</p></div></table></div><style id=t></style><i id=u></i>`, 't.sheet.disabled=true', 'u.textContent="b"'],
  'a line clamp in a kept box': [`<div style="display:flex">${text}<section style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;min-width:0;flex:1 1 0">${text} ${text}<p>${text}</p></section><p id=t style="width:20px">a</p></div>`, 't.style.width="400px"', 't.style.width="450px"', 't.style.width="20px"', 't.style.width="450px"'],
  'aspect ratio and grid areas': [`<div style="display:grid;grid-template-columns:auto 1fr;width:400px"><div id=t>a</div><div style="aspect-ratio:2">b</div><div style="min-width:50%;display:grid"><p>c</p></div></div>`, 't.textContent="a longer text"', 't.style.gridColumn="span 2"'],
  'style sheets': [`${flex}<style id=t>.x{color:red}</style><style id=u>p::before{content:"x"}</style><ol class=x><li>a</li><li>b</li></ol><div style="display:grid;font-size:1rem;width:10rem"><p class=x>${text}</p></div>`,
    't.textContent+=".none{width:3px}"', 't.sheet.insertRule("li::marker{font-size:2em}")', 'u.disabled=true', 't.textContent=".x{padding:9px}"', 't.textContent="html{font-size:20px}"', 't.textContent="@counter-style n{system:cyclic;symbols:nnn}li{list-style:n inside}"', 't.remove()'],
  'a sheet that is adopted': [`${flex}<div style="display:flex"><p class=x>a</p><b>b</b></div>`, 'const a=new CSSStyleSheet(); a.replaceSync(".x{margin:9px}p+b{float:left}"); document.adoptedStyleSheets=[a]', 'document.adoptedStyleSheets=[]'],
  'moved and hidden': [`${flex}<section><p>a</p></section><section id=t><div style="display:flex"><p>b</p></div></section>`, 't.previousSibling.before(t)', 't.hidden=true', 't.hidden=false', 't.style.display="contents"'],
  'a dialog comes and goes': [`${flex}<p>a</p><div><dialog id=t><p>a</p><p>b</p></dialog><p id=u>${text}</p></div>`, 't.showModal()', 't.lastChild.textContent="longer text"', 'u.textContent="b"', 'u.parentNode.before("c")', 't.close()', 't.show()', 't.close()'],
  'a popover comes and goes': [`${flex}<ol><li>a<li id=t popover>b<p>c</p></li><li id=u>d</ol>`, 't.showPopover()', 't.firstChild.data="e"', 'u.before(document.createElement("li"))', 't.hidePopover()', 't.remove()'],
  'text in a box out of the flow': [`${flex}<div style="position:fixed;right:0;top:9px"><p id=t>a</p><p>b</p></div><div style="position:relative">${flex}<div style="position:absolute;bottom:0"><p id=u>a</p><p>b</p></div></div>`, 't.textContent="longer text"', 'u.textContent="longer text"', 't.remove()'],
  'a page that is scrolled': [`${flex}<p id=t>a</p>${`<p>${text}</p>`.repeat(40)}<button id=u>a</button>${flex.repeat(20)}`, 'scrollTo(0,300);t.style.height="90px"', 't.textContent="longer text"', 'u.before("b")', 'u.focus()', 't.after(u)', 'u.blur()'],
  'a box that is scrolled': [`${flex}<div style="overflow:auto;height:90px"><p id=t>a</p>${`<p>${text}</p>`.repeat(9)}<p id=u>b</p></div>`, 't.parentNode.scrollTop=70;t.style.height="50px"', 'u.textContent="longer text"', 't.remove()'],
};

function tools() {
  const f = x => Math.round(x * 50) / 50;
  const rects = q => [...q.getClientRects()].map(r => [r.x, r.y, r.width, r.height].map(f).join()).join(' ');
  window.look = () => {
    const out = [];
    const into = root => {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const n = walk.currentNode;
        if (n.nodeType === 3) { const r = document.createRange(); r.selectNodeContents(n); out.push(`"${n.data.slice(0, 9)}" ${rects(r)}`); continue; }
        out.push(`${n.localName}.${n.className} ${rects(n)} scroll ${[n.scrollWidth, n.scrollHeight, n.scrollLeft, n.scrollTop]} client ${[n.clientWidth, n.clientHeight]}`);
        for (const part of ['::before', '::after']) if (getComputedStyle(n, part).content !== 'none') out.push(`${n.localName}${part} ${getComputedStyle(n, part).width}`);
        if (n.shadowRoot) into(n.shadowRoot);
      }
    };
    into(document.body);
    for (let y = 4; y < 400; y += 45) for (let x = 4; x < 600; x += 90) out.push(`at ${x},${y} ${document.elementFromPoint(x, y)?.localName}`);
    return out;
  };
  // Nothing is kept of a page with a foreignObject, nor from it to the next.
  window.fresh = () => {
    const x = document.createElement('div');
    x.style.cssText = 'position:absolute';
    x.innerHTML = '<svg width="9" height="9"><foreignObject width="9" height="9"></foreignObject></svg>';
    document.documentElement.append(x);
    document.body.offsetHeight;
    x.remove();
    document.body.offsetHeight;
  };
  window.differs = () => {
    const kept = look();
    fresh();
    const want = look();
    const at = want.findIndex((x, i) => x !== kept[i]);
    return at < 0 && kept.length === want.length ? null : `${kept[at]}\n  is from scratch\n${want[at]}`;
  };
}

// A page made of the seed, which `change` changes.
function random(seed) {
  let s = seed * 7919 + 13;
  const R = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; };
  const pick = a => a[R(a.length)];
  const phrase = n => Array.from({length: 1 + R(n)}, () => pick('a the fox jumps over lazy dogs unbelievably far supercalifragilistic'.split(' '))).join(' ');
  const values = {
    display: 'flex grid block inline-block inline flow-root none contents table table-cell list-item inline-flex', width: 'auto 50% 120px min-content fit-content',
    height: 'auto 50% 60px', 'min-height': '0 50px 40%', 'max-width': 'none 90px 70%', padding: '0 4px 2%', margin: '0 6px -5px auto 4%', 'margin-top': '20px -8px 0', 'margin-bottom': '20px 0',
    border: '0 1px_solid_red', flex: '1 none 1_1_90px', 'flex-direction': 'row column row-reverse', 'flex-wrap': 'wrap nowrap', 'align-items': 'center end stretch baseline', 'justify-content': 'center end space-between',
    gap: '0 9px', 'grid-template-columns': '1fr_1fr auto_1fr repeat(auto-fill,minmax(80px,1fr))', 'grid-column': 'span_2 auto', overflow: 'hidden auto visible', 'white-space': 'nowrap normal pre-wrap',
    'text-align': 'center right justify', 'font-size': '12px 18px 1.2em', 'line-height': '1 1.6', direction: 'rtl ltr', 'vertical-align': 'top middle 4px', 'box-sizing': 'border-box', 'aspect-ratio': '2 auto',
    float: 'left right none', clear: 'both none', position: 'relative absolute static sticky', top: '3px auto 10%', right: '5px auto', transform: 'translate(3px) scale(1.2) none', 'counter-reset': 'c none', 'counter-increment': 'c none',
    'list-style': 'inside none disc', contain: 'layout size none', 'border-collapse': 'collapse separate', zoom: '1 1.5', visibility: 'hidden visible',
  };
  const style = () => { const k = pick(Object.keys(values)); return `${k}:${pick(values[k].split(' ')).replaceAll('_', ' ')}`; };
  const attrs = () => R(3) ? ` class="c${R(12)} c${R(12)}"` : ` style="${style()}"`;
  const kids = d => Array.from({length: 1 + R(4)}, () => make(d + 1)).join('');
  const make = d => {
    const k = R(d > 3 ? 4 : 14);
    if (k < 3) return phrase(9) + ' ';
    if (k === 3) return `<b${attrs()}>${phrase(4)}</b> `;
    if (k === 4) return `<ol${attrs()}>${Array.from({length: 1 + R(3)}, () => `<li${attrs()}>${kids(d)}</li>`).join('')}</ol>`;
    if (k === 5) return `<table${attrs()}>${Array.from({length: 1 + R(3)}, () => `<tr${attrs()}><td${attrs()}>${kids(d)}</td><td${R(4) ? '' : ' rowspan=2'}>${phrase(3)}</td></tr>`).join('')}</table>`;
    if (k === 6) return pick([`<input value="a"${attrs()}>`, `<button${attrs()}>${phrase(2)}</button>`, `<img width=30 height=20${attrs()}>`, '<br>']);
    return `<div style="display:${pick(['flex', 'grid', 'block'])}" class="c${R(12)}">${kids(d)}</div>`;
  };
  document.head.innerHTML = `<style>body{font:14px/1.3 Arial}${Array.from({length: 12}, (_, i) => `.c${i}{${style()};${style()}}`).join('')}
    .c3::before{content:"${phrase(2)}";${style()}}.c4::after{content:counter(c)}.c5>*{${style()}}.c6+*{${style()}}</style>`;
  document.body.innerHTML = `<div style="display:flex">${make(0)}</div>${kids(0)}`;
  window.change = () => {
    const all = [...document.body.querySelectorAll('*')], e = pick(all);
    const k = R(12);
    if (k > 9) {
      const last = document.head.lastChild;
      if (last !== document.head.firstChild && R(3) === 0) { last.remove(); return 'a sheet less'; }
      const rule = `${pick(['.none', `.c${R(12)}`, `.c${R(12)}::before`, `.c${R(12)}>*`, 'li::marker'])}{${style()}}`;
      document.head.append(Object.assign(document.createElement('style'), {textContent: rule}));
      return rule;
    }
    if (k < 3) {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), texts = [];
      while (walk.nextNode()) texts.push(walk.currentNode);
      if (texts.length) pick(texts).data = R(6) ? phrase(9) : '';
      return 'text';
    }
    if (!e) { document.body.append(phrase(3), document.createElement('p')); return 'refill'; }
    if (k < 5) { e.classList.toggle('c' + R(12)); return `class of ${e.localName}`; }
    if (k < 7) { const d = style(); e.style.cssText += ';' + d; return `${d} on ${e.localName}`; }
    if (k === 7) { e.insertAdjacentHTML(pick(['beforeend', 'afterbegin', 'beforebegin', 'afterend']), make(2)); return `more at ${e.localName}`; }
    if (k === 8) { e.remove(); return `no ${e.localName}`; }
    const p = pick(all);
    if (!e.contains(p)) p.before(e);
    return `${e.localName} moved`;
  };
}

try {
  let output = '';
  const endpoint = await new Promise((done, fail) => {
    host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(output += d); if (m) done(m[0]); });
    host.once('exit', () => fail(new Error('host exited')));
  });
  const browser = await chromium.connectOverCDP(endpoint);
  const open = async body => {
    const page = await browser.newPage({viewport: {width: 640, height: 480}});
    await page.setContent(`<!DOCTYPE html><body>${body}`);
    await page.evaluate(`(${tools})()`);
    return page;
  };
  const wrong = [];
  const compare = async (page, name) => {
    const kept = await page.screenshot();
    const bad = await page.evaluate('differs()');
    if (bad) wrong.push(`${name}:\n${bad}`);
    else if (!kept.equals(await page.screenshot())) wrong.push(`${name}: another picture`);
  };

  for (const [name, [body, ...changes]] of Object.entries(cases)) {
    const page = await open(body);
    for (const change of changes) {
      const bad = await page.evaluate(`{ const t = document.getElementById('t'), u = document.getElementById('u'); fresh(); ${change}; differs(); }`);
      if (bad) wrong.push(`${name}, ${change}:\n${bad}`);
    }
    // The same in a row, so that boxes stay for more than one layout.
    const again = await open(body);
    await again.evaluate(`{ const t = document.getElementById('t'), u = document.getElementById('u'); document.body.offsetHeight; ${changes.map(c => c + '; document.body.offsetHeight').join(';')} }`);
    await compare(again, `${name}, all`);
    await page.close();
    await again.close();
  }

  for (let seed = +opt.seed; seed < +opt.seed + +opt.pages; seed++) {
    const page = await open('');
    const bad = await page.evaluate(`{ (${random})(${seed}); document.body.offsetHeight; let bad = null; const log = [];
      for (let i = 1; i <= 24 && !bad; i++) { log.push(change()); document.body.offsetHeight; if (i % 4 === 0) bad = differs(); }
      bad && log.join(', ') + ':\\n' + bad; }`);
    if (bad) wrong.push(`page ${seed}, ${bad}`);
    else if (seed % 6 === 0) {
      await page.evaluate('for (let i = 0; i < 4; i++) { change(); document.body.offsetHeight; }');
      await compare(page, `page ${seed}`);
    }
    await page.close();
  }
  assert.deepEqual(wrong, [], wrong.join('\n'));

  // Text right in a scroller stays where it was scrolled to.
  const log = await open(`<div id=t style="overflow:auto;width:30px;height:60px">${'a b c d e f '.repeat(9)}</div><p id=u>a</p>`);
  assert.deepEqual(await log.evaluate(`{ const u = document.getElementById('u'), t = document.getElementById('t'); t.scrollTop = 40; [1, 2, 3].map(i => { u.append(document.createElement('p')); return t.scrollTop; }); }`), [40, 40, 40]);

  // What was on a page and is gone neither costs time nor hides a change of what takes its place in memory.
  const past = await open('<style>#w p{margin:0}</style><div id=w></div><div style="display:flex"><p id=t>a</p></div>');
  const cdp = await past.context().newCDPSession(past);
  await past.evaluate(`{
    globalThis.read = () => document.body.offsetHeight;
    globalThis.add = n => { const s = document.createElement('div'); s.innerHTML = '<div><p>a</p></div>'.repeat(n); w.append(s); return s; };
    globalThis.steps = () => { const from = performance.now(); for (let i = 0; i < 300; i++) { t.textContent = 'text ' + i; read(); } return performance.now() - from; };
    read(); steps(); 0;
  }`);
  await past.evaluate(`{ add(30); read(); for (const e of w.querySelectorAll('*')) e.style.height = '30px'; w.replaceChildren(); read(); 0; }`);
  await cdp.send('HeapProfiler.collectGarbage');
  assert.equal(await past.evaluate(`{
    document.documentElement.style.fontSize = '17px';
    read(); read(); add(30); read(); read();
    [...w.querySelectorAll('p')].filter(e => { const was = read(); e.style.height = '50px'; return read() === was; }).length;
  }`), 0, 'changes were missed');
  // Also when all styles are worked out again before the next layout, and there are more of them than before.
  await past.evaluate(`{ globalThis.restyle = n => { document.head.append(Object.assign(document.createElement('style'), {textContent: 'html{outline-width:' + n + 'px}'})); }; w.replaceChildren(); restyle(1); read(); }`);
  await cdp.send('HeapProfiler.collectGarbage');
  assert.equal(await past.evaluate(`[...add(60).querySelectorAll('p')].forEach((e, i) => e.style.width = i + 'px'); restyle(2); read(); w.lastChild.style.height = '9px'; [w.offsetHeight, w.lastChild.offsetHeight].join()`), '9,9');
  // What was beside the page while all was laid out afresh, and is put back, shows what changes deep in it.
  assert.equal(await past.evaluate(`{
    document.head.append(Object.assign(document.createElement('style'), {textContent: '.deep:focus{height:70px}'}));
    w.replaceChildren(); read();
    const back = document.createElement('div');
    back.innerHTML = '<div><div><div class=deep tabindex=0 style="line-height:20px">a</div></div></div>';
    document.body.style.columns = 2; read(); document.body.style.columns = '';
    for (let i = 0; i < 20; i++) { w.append('b'); read(); w.lastChild.remove(); read(); }
    w.append(back); read(); w.append(document.createElement('i')); read();
    const were = [back.offsetHeight];
    back.querySelector('.deep').focus(); were.push(back.offsetHeight);
    document.activeElement.blur(); were.push(back.offsetHeight);
    were.join();
  }`), '20,70,20', 'what was put back is not looked after');
  await past.evaluate('w.replaceChildren(); read()');
  const before = await past.evaluate('steps()');
  await past.evaluate('add(15000); read(); w.replaceChildren(); read()');
  await cdp.send('HeapProfiler.collectGarbage');
  const after = await past.evaluate('steps(), steps()');
  assert.ok(after < before * 2.5, `300 texts take ${before.toFixed(1)} ms, and ${after.toFixed(1)} once there was more on the page`);

  // One text of many next to a flex container takes a small part of the time
  // that a new layout of the page takes, and so does a sheet for nothing on it.
  const page = await open(`<div style="display:flex"><main>${'<div style="display:flex;padding:4px"><b>name</b><p>some text of a message</p></div>'.repeat(1500)}</main><p id=t>a</p></div>`);
  const [few, sheet, all] = await page.evaluate(`{
    const t = document.getElementById('t'), time = f => { const list = []; for (let i = 0; i < 9; i++) { const from = performance.now(); f(i); document.body.offsetHeight; list.push(performance.now() - from); } return list.sort((a, b) => a - b)[4]; };
    document.body.offsetHeight;
    [time(i => t.textContent = 'text ' + i), time(i => document.head.append(Object.assign(document.createElement('style'), {textContent: '.none' + i + '{color:red}'}))), time(i => document.body.style.zoom = 1 + i % 2 / 10)];
  }`);
  assert.ok(few < all / 3, `a text takes ${few.toFixed(1)} ms, the whole page ${all.toFixed(1)}`);
  assert.ok(sheet < all * 0.6, `a sheet takes ${sheet.toFixed(1)} ms, the whole page ${all.toFixed(1)}`);
  // Nor are the other cells of a table laid out again.
  const table = await open(`${flex}<table style="border-collapse:collapse">${'<tr><td>1</td><td>some words</td><td id=t>of a cell</td><td>that is not changed</td></tr>'.repeat(1500)}</table>`);
  const [cell, cells] = await table.evaluate(`{
    const t = document.getElementById('t'), time = f => { const list = []; for (let i = 0; i < 9; i++) { const from = performance.now(); f(i); document.body.offsetHeight; list.push(performance.now() - from); } return list.sort((a, b) => a - b)[4]; };
    document.body.offsetHeight;
    [time(i => t.textContent = 'text ' + i), time(i => document.body.style.zoom = 1 + i % 2 / 10)];
  }`);
  assert.ok(cell < cells * 0.4, `a cell takes ${cell.toFixed(1)} ms, the whole table ${cells.toFixed(1)}`);
  // Nor is a page around what comes to the top layer, or is fixed.
  const top = await open(`<div>${'<div style="display:flex;padding:4px"><b>name</b><p>some text of a message</p></div>'.repeat(1500)}</div><div style="position:fixed;top:0"><p id=t>a</p></div><dialog><p>a</p></dialog><div id=u popover>a</div>`);
  const [fixed, modal, below, popover, whole] = await top.evaluate(`{
    const t = document.getElementById('t'), u = document.getElementById('u'), d = document.querySelector('dialog'), b = document.querySelector('p');
    const time = f => { const list = []; for (let i = 0; i < 9; i++) { const from = performance.now(); f(i); document.body.offsetHeight; list.push(performance.now() - from); } return list.sort((a, b) => a - b)[4]; };
    document.body.offsetHeight;
    [time(i => t.textContent = 'text ' + i), time(i => i % 2 ? d.close() : d.showModal()), time(i => b.textContent = 'text ' + i), time(i => i % 2 ? u.hidePopover() : u.showPopover()), time(i => document.body.style.zoom = 1 + i % 2 / 10)];
  }`);
  for (const [name, ms] of Object.entries({'a fixed text': fixed, 'a dialog': modal, 'a text below a dialog': below, 'a popover': popover})) assert.ok(ms < whole / 2, `${name} takes ${ms.toFixed(1)} ms, the whole page ${whole.toFixed(1)}`);
  // Nor when the page has been scrolled.
  const far = await open(`<style>:focus{color:red}</style><div>${'<div tabindex=0 style="display:flex;padding:4px"><b>name</b><p>some text of a message</p></div>'.repeat(1500)}</div>`);
  const [scrolled, focus, again] = await far.evaluate(`{
    const l = document.querySelectorAll('[tabindex]');
    const time = f => { const list = []; for (let i = 0; i < 9; i++) { const from = performance.now(); f(i); document.body.offsetHeight; list.push(performance.now() - from); } return list.sort((a, b) => a - b)[4]; };
    scrollTo(0, 5000);
    [time(i => l[300].lastChild.textContent = 'text ' + i), time(i => l[300 + i].focus({preventScroll: true})), time(i => document.body.style.zoom = 1 + i % 2 / 10)];
  }`);
  for (const [name, ms] of Object.entries({'a text': scrolled * 2, 'a focus': focus})) assert.ok(ms < again / 2, `${name} takes too long on a scrolled page: ${scrolled.toFixed(1)} and ${focus.toFixed(1)} ms, the whole page ${again.toFixed(1)}`);
  await browser.close();
  console.log(`ok: ${Object.keys(cases).length} cases and ${opt.pages} random pages; a text takes ${few.toFixed(1)} ms, a sheet ${sheet.toFixed(1)}, the whole page ${all.toFixed(1)}; a cell ${cell.toFixed(1)}, the whole table ${cells.toFixed(1)}`);
} finally {
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM');
  await exited;
}
