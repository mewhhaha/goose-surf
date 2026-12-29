// Selectors through querySelectorAll and through restyling, then one case per
// property: change it on n elements and read the result back.
const setup = (n, root, h, a) => {
  if (a.rule) h.style(root, a.rule);
  const list = document.createElement('div');
  list.className = 'list';
  list.innerHTML = Array.from({length: n}, (_, i) => `<div class="item ${i % 2 ? 'odd' : 'even'}" data-i="${i}" lang="en"><span class="a">t${i}</span><b class="t" title="x y z">u</b></div>`).join('');
  root.append(list);
  return list;
};
const N = n => n, HALF = n => Math.floor(n / 2), REST = n => n - 1;
const selectors = {
  '.item': N, 'div': n => n + 1, '*': n => 3 * n + 1, '.item.odd': HALF, '.list .t': N, '.list > .item > .t': N, 'div div b': N,
  '.a + .t': N, '.item + .item': REST, '.item ~ .item': REST, '.even ~ .odd .t': HALF,
  '[data-i]': N, '[data-i="0"]': () => 1, '[title~="y"]': N, '[title*="y z"]': N, '[title$="Z" i]': N, ':lang(en).item': N,
  // Every .a, the first .item and .list.
  ':first-child': n => n + 2, ':last-child': n => n + 2, ':only-child': () => 1, '.item:nth-child(2n)': HALF, '.item:nth-last-child(2n)': HALF,
  '.item:nth-of-type(2n)': HALF, '.item:nth-last-of-type(2n)': HALF, 'b:only-of-type': N, '.item:nth-child(2n of .item)': HALF,
  ':not(.item)': n => 2 * n + 1, ':is(.a,.t)': n => 2 * n, ':where(.odd,.x) :is(.t)': HALF, '.item:has(.t)': N, '.item:has(> .a + .t)': N, '.item:has(+ .item)': REST, '.item:has(~ .item)': REST,
  '.list:has(.nope)': () => 0, ':empty': () => 0, ':scope > .list': () => 1, '.nope .t': () => 0, ':hover .t': () => 0,
};

const around = ['elements', 'rules', 'quirks', 'deep'];
const query = {}, restyle = {}, single = {};
for (const [sel, count] of Object.entries(selectors)) {
  query['qsa ' + sel] = {setup, args: {}, around, run: new Function('s', 'n', 'root', `return root.querySelectorAll(${JSON.stringify(sel)}).length`), expect: count};
  if (sel.includes(':scope') || sel.includes(':hover') || sel === ':only-child' || count(5) === 0) continue;
  // The rule is active only under .on, so toggling it restyles every subject.
  const rule = '.on ' + sel;
  restyle['restyle ' + sel] = {n: 50, setup, args: {rule: `.t,.a,.item{outline-width:1px}${rule}{scroll-margin-top:7px}`, sel},
    run: (list, n, root, h, a) => {
      let hits = 0;
      root.classList.add('on');
      for (const e of root.querySelectorAll(a.sel)) if (getComputedStyle(e).scrollMarginTop === '7px') hits++;
      return hits === root.querySelectorAll(a.sel).length && hits > 0;
    }, expect: true};
  // One element changes; n others are around it.
  single['one class change with ' + sel] = {n: 50, grow: 1, setup, args: {rule: `${sel}{letter-spacing:1px}.mark{letter-spacing:2px}`},
    run: (list, n, root, h) => { const e = list.children[n >> 1]; let k = 0; for (let i = 0; i < 20; i++) { e.classList.toggle('mark'); if (getComputedStyle(e).letterSpacing) k++; } h.flush(root); return k; }, expect: 20};
}

const properties = {
  color: 'rgb(1, 2, 3)', backgroundColor: 'rgb(1, 2, 3)', opacity: '0.5', visibility: 'hidden', width: '50px', height: '50px', minWidth: '900px', maxHeight: '3px',
  marginTop: '5px', paddingLeft: '5px', borderTopWidth: '5px', borderTopLeftRadius: '5px', boxShadow: 'rgb(1, 2, 3) 1px 2px 3px 0px', outlineOffset: '3px',
  display: 'flex', position: 'absolute', float: 'left', clear: 'both', overflowX: 'hidden', zIndex: '3', top: '3px', boxSizing: 'border-box',
  fontSize: '20px', fontWeight: '700', fontStyle: 'italic', fontFamily: 'monospace', lineHeight: '30px', letterSpacing: '3px', wordSpacing: '3px', textAlign: 'right', textIndent: '9px', textTransform: 'uppercase', textDecorationLine: 'underline', whiteSpaceCollapse: 'preserve', wordBreak: 'break-all', textShadow: 'rgb(1, 2, 3) 1px 1px 1px', direction: 'rtl', writingMode: 'vertical-rl',
  transform: 'matrix(1, 0, 0, 1, 5, 0)', filter: 'blur(2px)', clipPath: 'circle(5px)', backgroundImage: 'linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6))', willChange: 'transform', contain: 'layout', contentVisibility: 'hidden',
  flexGrow: '2', order: '3', alignSelf: 'center', gridColumnStart: '2', columnCount: '2', cursor: 'pointer', pointerEvents: 'none', listStyleType: 'square', tableLayout: 'fixed', verticalAlign: 'top', aspectRatio: '2 / 1', objectFit: 'cover', counterIncrement: 'a 1', animationName: 'zz', transitionDuration: '1s',
};
const props = {};
for (const [name, value] of Object.entries(properties))
  props['set ' + name] = {n: 25, setup: (n, root, h, a) => { const s = h.fill(root, n); if (a.name === 'borderTopWidth') for (const e of s) e.style.borderTopStyle = 'solid'; return s; }, args: {name, value},
    run: (s, n, root, h, a) => {
      const last = s[n - 1], before = getComputedStyle(last)[a.name];
      for (const e of s) e.style[a.name] = a.value;
      h.flush(root);
      const after = getComputedStyle(last)[a.name];
      return before !== after ? after : 'unchanged ' + after;
    }, expect: (n, s, a) => a.value};

const media = {
  'media query flips rules': {n: 50, setup: (n, root, h) => { const st = h.style(root, Array.from({length: 50}, (_, i) => `@media (min-width:${i}px){.m${i}{color:red}}`).join('') + '@media print{.item{color:rgb(1,2,3)}}'); return [st, h.fill(root, n)]; }, run: ([st, s], n) => { st.sheet.cssRules[50].media.mediaText = 'screen'; let k = 0; for (const e of s) if (getComputedStyle(e).color === 'rgb(1, 2, 3)') k++; return k; }, expect: n => n},
  'root variable change': {n: 50, vary: {inherited: (s, n, root) => { for (let i = 0; i < 60; i++) root.style.setProperty('--q' + i, i + 'px'); }}, setup: (n, root, h) => { h.style(root, '.item{width:var(--w)}'); root.style.setProperty('--w', '10px'); return h.fill(root, n); }, run: (s, n, root) => { root.style.setProperty('--w', '20px'); let k = 0; for (const e of s) k += e.offsetWidth; return k; }, expect: n => 20 * n},
  'variable chain': {n: 20, max: 500, setup: (n, root, h) => { h.style(root, '#root{--v0:5px;' + Array.from({length: n}, (_, i) => `--v${i + 1}:var(--v${i})`).join(';') + `}.item{width:var(--v${n})}`); return h.fill(root, 1)[0]; }, run: (e, n, root) => { root.style.setProperty('--v0', '9px'); return e.offsetWidth; }, expect: 9},
  'rules matching one element': {n: 50, setup: (n, root, h) => { h.style(root, Array.from({length: n}, (_, i) => `.item:not(.z${i}){width:${i + 1}px}`).join('')); return h.fill(root, 1)[0]; }, run: (e, n) => { e.classList.add('k'); return e.offsetWidth; }, expect: n => n},
  'nested rules': {n: 50, setup: n => Array.from({length: n}, (_, i) => `.n${i}{color:red;& .x{color:blue;&:hover{top:0}}}`).join(''), run: (s, n, root, h) => { const e = h.style(root, s); h.flush(root); return e.sheet.cssRules.length; }, expect: n => n},
  'nested layers and scopes': {n: 50, setup: n => Array.from({length: n}, (_, i) => `@layer l${i}{.item{width:${i + 1}px}}`).join(''), run: (s, n, root, h) => { const e = h.fill(root, 1)[0]; h.style(root, s); return e.offsetWidth; }, expect: n => n},
  'container query flips': {n: 25, setup: (n, root, h) => { h.style(root, '.box{container-type:inline-size;width:100px}@container (min-width:150px){.box i{display:block;height:7px}}'); root.insertAdjacentHTML('beforeend', '<div class=box><i></i></div>'.repeat(n)); return [...root.querySelectorAll('.box')]; }, run: s => { for (const e of s) e.style.width = '200px'; let k = 0; for (const e of s) k += e.offsetHeight; return k; }, expect: n => 7 * n},
  'generated content and counters': {n: 50, setup: (n, root, h) => { h.style(root, '#root{counter-reset:c}.item{counter-increment:c}.on .item::before{content:counter(c) ". "}'); return h.fill(root, n); }, run: (s, n, root) => { const w = root.getBoundingClientRect().height; root.className = 'on'; return getComputedStyle(s[n - 1], '::before').content.length > 5 && root.getBoundingClientRect().height >= w; }, expect: true},
  'keyframe animations start': {n: 25, setup: (n, root, h) => { h.style(root, '@keyframes kk{from{opacity:0}to{opacity:1}}.on .item{animation:kk 100s infinite}'); return h.fill(root, n); }, run: (s, n, root) => { root.className = 'on'; return root.getAnimations({subtree: true}).length; }, expect: n => n},
  'transitions start': {n: 25, setup: (n, root, h) => { h.style(root, '.item{transition:width 100s;width:10px}.on .item{width:500px}'); return h.fill(root, n); }, run: (s, n, root) => { root.className = 'on'; return root.getAnimations({subtree: true}).length; }, expect: n => n},
  'element.animate': {n: 25, setup: (n, root, h) => h.fill(root, n), run: (s, n, root) => { for (const e of s) e.animate({opacity: [0, 1]}, 100000); return document.getAnimations().length; }, expect: n => n, end: s => s.forEach(e => e.getAnimations().forEach(a => a.cancel()))},
};

export default {
  select: {cases: query},
  restyle: {around, cases: restyle},
  single: {around: ['elements', 'quirks'], cases: single},
  props: {around: ['elements', 'quirks'], cases: props},
  cssrules: {around: ['elements', 'rules', 'quirks', 'vars'], cases: media},
};
