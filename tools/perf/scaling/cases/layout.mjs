// Layout modes: build a tree of n parts and lay it out, then change one part.
const build = {
  'block': ['<div class=c>', '<div class=i>text here</div>', '</div>', ''],
  'inline text': ['<p class=c>', 'some <b class=i>words</b> here ', '</p>', ''],
  'inline-block': ['<div class=c>', '<span class=i>ab</span> ', '</div>', '.i{display:inline-block;width:40px}'],
  'float': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.c{display:flow-root}.i{float:left;width:43px;margin:2px}'],
  'float uneven': ['<div class=c>', '<div class=i>ab</div><div class="i t">ab</div>', '</div>', '.c{display:flow-root}.i{float:left;width:43px;height:20px}.t{height:33px;float:right}'],
  'flex row': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.c{display:flex}.i{flex:1 1 auto}'],
  'flex wrap': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.c{display:flex;flex-wrap:wrap}.i{flex:1 0 50px}'],
  'flex column': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.c{display:flex;flex-direction:column}'],
  'flex min/max clamps': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.c{display:flex}.i{flex:1 1 9px}' + Array.from({length: 40}, (_, i) => `.i:nth-child(40n + ${i}){max-width:${i}px}`).join('')],
  'grid auto rows': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.c{display:grid;grid-template-columns:repeat(4,1fr)}'],
  'grid auto columns': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.c{display:grid;grid-template-columns:repeat(4,auto)}'],
  'grid dense spans': ['<div class=c>', '<div class=i>ab</div><div class="i w">cd</div>', '</div>', '.c{display:grid;grid-template-columns:repeat(5,1fr);grid-auto-flow:dense}.w{grid-column:span 3}'],
  'grid spans auto': ['<div class=c>', '<div class=i>ab</div><div class="i w">cd ef</div>', '</div>', '.c{display:grid;grid-template-columns:repeat(8,auto)}.w{grid-column:span 3}'],
  'table': ['<table class=c>', '<tr><td class=i>ab<td>cd<td>ef', '</table>', ''],
  'table fixed': ['<table class=c>', '<tr><td class=i>ab<td>cd<td>ef', '</table>', '.c{table-layout:fixed;width:300px}'],
  'table rowspan': ['<table class=c>', '<tr><td class=i rowspan=2>ab<td>cd<tr><td>ef', '</table>', ''],
  'table collapsed borders': ['<table class=c>', '<tr><td class=i>ab<td>cd<td>ef', '</table>', '.c{border-collapse:collapse}td{border:1px solid}'],
  'absolute': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.c{position:relative;height:500px}.i{position:absolute;top:3px;left:5px}'],
  'sticky': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.i{position:sticky;top:0}'],
  'columns': ['<div class=c>', '<div class=i>ab cd ef</div>', '</div>', '.c{columns:3}'],
  'lists': ['<ol class=c>', '<li class=i>ab</li>', '</ol>', ''],
  'relative and transform': ['<div class=c>', '<div class=i>ab</div>', '</div>', '.i{position:relative;top:1px;transform:translateX(1px)}'],
  'margin collapse': ['<div class=c>', '<div class=i><p></p></div>', 'x</div>', ''],
  'fit-content children': ['<div class=c>', '<div class=i><span>ab</span> cd</div>', '</div>', '.c{width:max-content}.i{width:fit-content}'],
  'overflow scrollers': ['<div class=c>', '<div class=i><p>ab</p></div>', '</div>', '.i{overflow:auto;height:20px}'],
  'svg inline icons': ['<div class=c>', '<span class=i><svg width=10 height=10><path d="M0 0L5 5"/></svg></span>', '</div>', ''],
  'ruby': ['<p class=c>', '<ruby class=i>漢<rt>kan</rt></ruby>', '</p>', ''],
  'content-visibility': ['<div class=c>', '<div class=i><p>ab</p></div>', '</div>', '.i{content-visibility:auto;contain-intrinsic-size:10px}'],
  'percent heights': ['<div class=c>', '<div class=i><p>ab</p></div>', '</div>', '.c{height:900px}.i{height:10%}.i p{height:50%}'],
};
// Nested once per level; exponential blowups show up here.
const nest = {
  'block': 'div{padding-left:1px}', 'flex': '.c div{display:flex}', 'flex column': '.c div{display:flex;flex-direction:column}', 'flex stretch auto height': '.c div{display:flex;flex-wrap:wrap}', 'grid': '.c div{display:grid}', 'grid auto columns': '.c div{display:grid;grid-template-columns:auto auto}',
  'inline-block': '.c div{display:inline-block}', 'float': '.c div{float:left}', 'fit-content': '.c div{width:fit-content}', 'table': '.c div{display:table}', 'table-cell': '.c div{display:table-cell}', 'absolute': '.c div{position:absolute}', 'columns': '.c div{columns:2}', 'percent': '.c div{height:99%;width:99%}', 'overflow auto': '.c div{overflow:auto}', 'inline-flex': '.c div{display:inline-flex}', 'aspect ratio': '.c div{aspect-ratio:2;width:fit-content}', 'container': '.c div{container-type:inline-size}',
};
const first = {}, change = {}, nested = {}, reads = {};
for (const [name, args] of Object.entries(build)) {
  const setup = (n, root, h, [open, part, close, css]) => { h.style(root, css); const box = document.createElement('div'); box.innerHTML = open + part.repeat(n) + close; return box; };
  first['build ' + name] = {n: 25, setup, args, run: (box, n, root) => { root.append(box); const l = box.querySelectorAll('.i'); const r = l[l.length - 1].getBoundingClientRect(); return l.length >= n && r.width >= 0 && box.getBoundingClientRect().width > 0 && box.offsetHeight > 0; }, expect: true};
  if (name === 'margin collapse') continue;
  change['change one in ' + name] = {n: 25, setup: (n, root, h, [open, part, close, css]) => { h.style(root, css); root.insertAdjacentHTML('beforeend', open + part.repeat(n) + close); return root.querySelectorAll('.i')[n >> 1]; }, args,
    run: (e, n, root) => { let k = 0; for (let i = 0; i < 10; i++) { e.style.paddingLeft = 3 + i + 'px'; if (e.getBoundingClientRect().width > 0 && getComputedStyle(e).paddingLeft === 3 + i + 'px') k++; } return k; }, expect: 10};
}
for (const [name, css] of Object.entries(nest))
  // Nested columns take Chromium seconds at 32 levels.
  nested['nested ' + name] = {n: name === 'columns' ? 1 : 4, max: name === 'columns' ? 2 : 32, args: css, setup: (n, root, h, css) => { h.style(root, css); const box = document.createElement('div'); box.className = 'c'; box.innerHTML = '<div>'.repeat(n) + 'text' + '</div>'.repeat(n); root.append(box); let e = box; while (e.firstElementChild) e = e.firstElementChild; return e; },
    run: (e, n, root, h) => { let k = 0; for (let i = 0; i < 5; i++) { e.firstChild.data = 'text' + i; e.style.paddingRight = i + 'px'; h.flush(root); if (e.getBoundingClientRect().width >= 0) k++; } return k; }, expect: 5};

const rows = (n, root, h) => h.fill(root, n);
Object.assign(reads, {
  'getBoundingClientRect': {setup: rows, run: s => { let k = 0; for (const e of s) if (e.getBoundingClientRect().height > 0) k++; return k; }, expect: n => n},
  'offsetTop': {setup: rows, run: s => { let last = -1, k = 0; for (const e of s) { if (e.offsetTop > last) k++; last = e.offsetTop; } return k; }, expect: n => n},
  'offsetParent': {setup: rows, run: s => { let k = 0; for (const e of s) if (e.offsetParent === document.body) k++; return k; }, expect: n => n},
  'scrollHeight': {setup: rows, run: s => { let k = 0; for (const e of s) if (e.scrollHeight > 0) k++; return k; }, expect: n => n},
  'scrollHeight of the list': {setup: rows, run: (s, n, root) => { let k = 0; for (let i = 0; i < 100; i++) if (root.scrollHeight >= n) k++; return k; }, expect: 100},
  'getClientRects': {setup: rows, run: s => { let k = 0; for (const e of s) k += e.getClientRects().length; return k; }, expect: n => n},
  'elementFromPoint': {setup: rows, run: (s, n) => { let k = 0; for (let i = 0; i < 100; i++) if (document.elementFromPoint(20, 5 + i * 3)) k++; return k; }, expect: 100},
  'checkVisibility': {setup: rows, run: s => { let k = 0; for (const e of s) if (e.checkVisibility()) k++; return k; }, expect: n => n},
  'scrollTop writes': {setup: (n, root, h) => { root.style.cssText = 'height:50px;overflow:auto'; h.fill(root, n); }, run: (s, n, root) => { let k = 0; for (let i = 0; i < 50; i++) { root.scrollTop = i; if (root.scrollTop === i) k++; } return k; }, expect: 50},
  'scrollIntoView': {n: 25, setup: (n, root, h) => { root.style.cssText = 'height:50px;overflow:auto'; return h.fill(root, n); }, run: (s, n, root) => { for (const e of s) e.scrollIntoView(); return root.scrollTop > 0; }, expect: true},
  'read layout after each append': {n: 10, max: 100, grow: 1, run: (s, n, root) => { for (let i = 0; i < n; i++) { const e = document.createElement('p'); e.textContent = 'x'; root.append(e); e.offsetTop; } return root.childNodes.length; }, expect: n => n},
  'read layout after each remove': {n: 10, max: 100, grow: 1, setup: rows, run: (s, n, root) => { for (const e of s) { e.remove(); root.offsetHeight; } return root.offsetHeight; }, expect: 0},
  'read layout after each text change': {n: 10, max: 200, setup: rows, run: s => { let k = 0; for (const e of s) { e.firstChild.data = 'new'; k += e.offsetHeight > 0; } return k; }, expect: n => n},
  'read layout after display toggles': {n: 10, max: 200, setup: rows, run: s => { let k = 0; for (const e of s) { e.style.display = 'none'; k += e.offsetHeight; } return k; }, expect: 0},
  'resize container': {n: 25, setup: (n, root, h) => { root.style.width = '400px'; return h.fill(root, n, 'p', () => 'some words that wrap when the box gets narrow enough'); }, run: (s, n, root) => { const seen = new Set(); for (let i = 0; i < 6; i++) { root.style.width = 400 - i * 60 + 'px'; seen.add(root.offsetHeight); } return seen.size > 1; }, expect: true},
  'unrelated write keeps layout': {setup: rows, run: (s, n, root) => { let k = 0; for (let i = 0; i < 50; i++) { s[0].dataset.x = i; if (root.offsetHeight > 0) k++; } return k; }, expect: 50},
});
export default {
  layout: {around: ['elements', 'quirks'], cases: first},
  relayout: {around: ['elements', 'quirks', 'deep'], cases: change},
  nested: {around: ['quirks'], cases: nested},
  geometry: {around: ['elements', 'quirks', 'deep'], cases: reads},
};
