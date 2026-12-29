// Random pages with random changes, to test that layout after a change is the
// same as layout from scratch.
//   node tools/perf/findings/layout/random.mjs [--seed 1] [--pages 40] [--steps 12] [--shots] [--only SEED --verbose]
//     After each change it compares all boxes, lines, scroll sizes and hit tests
//     (--shots: the picture too) with those after a restyle of the whole page.
//   node tools/perf/findings/layout/random.mjs --against OTHER_OUT [...]
//     Compares two builds after each change instead.
//   --grids: more grids, and rules for siblings below a class.
// KS_OUT=/other/out tests another build. Four processes with their own --seed
// ranges of 40 pages take about 80 seconds.
//
// A build that keeps layouts also keeps them over a restyle. So it has to have
// a way to lay out from scratch: here, the attribute `nokeep` on <html>, which
// the ordinary build takes no notice of.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { values: o } = parseArgs({ options: {
  seed: { type: 'string', default: '1' }, pages: { type: 'string', default: '40' }, steps: { type: 'string', default: '12' },
  shots: { type: 'boolean' }, only: { type: 'string' }, verbose: { type: 'boolean' }, against: { type: 'string' }, grids: { type: 'boolean' },
} });

// Runs in the page.
function inPage(seed) {
  let s = seed * 7919 + 13;
  const R = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; };
  const pick = a => a[R(a.length)];
  const words = 'the quick brown fox jumps over a lazy dog and then runs unbelievably far away from supercalifragilistic hills to sea'.split(' ');
  const phrase = n => Array.from({ length: 1 + R(n) }, () => pick(words)).join(' ');
  const decl = () => pick([
    () => `display:${pick(['flex', 'grid', 'block', 'inline-block', 'inline-flex', 'inline', 'flow-root', 'none', 'table', 'contents', 'list-item'])}`,
    () => `width:${pick(['auto', '50%', '120px', '80px', '10em', 'min-content', 'fit-content', 'max-content', 'calc(100% - 20px)'])}`,
    () => `height:${pick(['auto', '50%', '60px', '100%', '3em'])}`,
    () => `min-height:${pick(['0', '50px', '40%'])}`, () => `max-width:${pick(['none', '200px', '70%'])}`, () => `max-height:${pick(['none', '90px'])}`,
    () => `padding:${pick(['0', '4px', '2%', '3px 9px', '1em'])}`, () => `margin:${pick(['0', '6px', '-5px', '10px auto', '1em 0', '4%'])}`,
    () => `border:${pick(['0', '1px solid red', '3px solid #ccc'])}`, () => `flex:${pick(['1', '0 0 auto', '1 1 100px', '2', 'none'])}`,
    () => `flex-direction:${pick(['row', 'column', 'row-reverse', 'column-reverse'])}`, () => `flex-wrap:${pick(['wrap', 'nowrap'])}`,
    () => `align-items:${pick(['center', 'start', 'end', 'stretch', 'baseline'])}`, () => `justify-content:${pick(['center', 'space-between', 'end', 'start'])}`,
    () => `align-self:${pick(['center', 'end', 'stretch'])}`, () => `gap:${pick(['0', '5px', '12px'])}`,
    () => `grid-template-columns:${pick(['1fr 1fr', '100px 1fr', 'auto auto auto', 'repeat(auto-fill,minmax(80px,1fr))', '1fr 2fr'])}`,
    () => `grid-column:${pick(['span 2', 'auto', '1 / -1'])}`, () => `overflow:${pick(['hidden', 'auto', 'visible', 'scroll', 'clip'])}`,
    () => `float:${pick(['left', 'right', 'none', 'none'])}`, () => `clear:${pick(['both', 'none'])}`,
    () => `position:${pick(['relative', 'absolute', 'static', 'sticky', 'static', 'relative'])};${pick(['top:3px', 'left:5px;right:5px', 'bottom:0', 'inset:4px', 'top:10%'])}`,
    () => `white-space:${pick(['nowrap', 'normal', 'pre-wrap'])}`, () => `text-overflow:ellipsis;overflow:hidden;white-space:nowrap`,
    () => `text-align:${pick(['center', 'right', 'justify', 'left'])}`, () => `font-size:${pick(['12px', '18px', '1.2em', '80%'])}`,
    () => `line-height:${pick(['1', '1.6', '22px', 'normal'])}`, () => `font-weight:bold`, () => `direction:${pick(['rtl', 'ltr'])}`,
    () => `vertical-align:${pick(['top', 'middle', 'baseline', 'bottom', '4px'])}`, () => `box-sizing:border-box`, () => `text-indent:12px`,
    () => `aspect-ratio:${pick(['2 / 1', '1', 'auto'])}`, () => `columns:${pick(['2', 'auto'])}`, () => `transform:translate(3px,4px)`, () => `order:${R(3) - 1}`,
    () => `letter-spacing:${pick(['1px', 'normal'])}`, () => `-webkit-line-clamp:2;display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden`,
    () => `contain:${pick(['layout', 'size', 'none', 'content'])}`, () => `writing-mode:${pick(['vertical-rl', 'horizontal-tb', 'horizontal-tb'])}`,
    () => `color:${pick(['red', 'blue'])}`, () => `text-transform:uppercase`, () => `list-style:${pick(['decimal inside', 'disc', 'none'])}`,
    () => `counter-increment:c`, () => `word-break:break-all`, () => `z-index:1`,
  ])();
  const css = Array.from({ length: 14 }, (_, i) => `.c${i}{${decl()};${decl()}${R(2) ? ';' + decl() : ''}}`).join('\n') +
    `\n.c3::before{content:"${phrase(2)}"} .c5::after{content:counter(c) " x"} .c7>*{${decl()}} .c8 + *{${decl()}} td{padding:2px 5px} .c9:first-child{${decl()}} .c1:empty{height:10px}`;
  const attrs = () => `${R(3) ? ` class="${Array.from({ length: 1 + R(2) }, () => 'c' + R(14)).join(' ')}"` : ''}${R(5) === 0 ? ` style="${decl()}"` : ''}`;
  const make = d => {
    const k = R(d > 4 ? 3 : 16);
    if (k < 3) return phrase(14) + ' ';
    if (k < 5) return `<${'span b a'.split(' ')[R(3)]}${attrs()}>${phrase(6)}</span> `.replace(/<(\w+)([^>]*)>(.*)<\/span>/, '<$1$2>$3</$1>');
    const kids = () => Array.from({ length: R(5) }, () => make(d + 1)).join('');
    if (k === 5) return `<ul${attrs()}>${Array.from({ length: 1 + R(4) }, () => `<li${attrs()}>${kids()}</li>`).join('')}</ul>`;
    if (k === 6) return `<table${attrs()}>${Array.from({ length: 1 + R(3) }, () => `<tr${attrs()}>${Array.from({ length: 1 + R(3) }, () => `<td${attrs()}>${make(d + 1)}</td>`).join('')}</tr>`).join('')}</table>`;
    if (k === 7) return pick([`<input value="${phrase(2)}"${attrs()}>`, `<img width="${10 + R(50)}" height="20"${attrs()}>`, `<button${attrs()}>${phrase(2)}</button>`, `<textarea${attrs()}></textarea>`, '<br>', '<hr>', `<select${attrs()}><option>${phrase(2)}</select>`]);
    if (k < 11) return `<div style="display:${pick(['flex', 'grid'])}"${attrs().replace(/ style=.*/, '')}>${kids()}${kids()}</div>`;
    return `<${pick(['div', 'div', 'p', 'section'])}${attrs()}>${kids()}</div>`.replace(/<(\w+)(.*)<\/div>$/s, '<$1$2</$1>');
  };
  const start = () => {
    document.head.innerHTML = `<style>body{margin:8px;font:14px/1.3 Arial}${css}</style><style id="zz"></style>`;
    document.body.innerHTML = Array.from({ length: 8 }, () => make(0)).join('');
    document.body.offsetHeight;
  };
  const step = () => {
    const all = [...document.body.querySelectorAll('*')];
    const count = 1 + (R(3) === 0 ? R(3) : 0), log = [];
    for (let q = 0; q < count; q++) {
      const e = all.length ? pick(all) : document.body;
      switch (R(13)) {
        case 0: case 1: case 2: { const w = document.createTreeWalker(document.body, 4), t = []; while (w.nextNode()) t.push(w.currentNode); if (t.length) { const x = pick(t); x.data = R(6) ? phrase(12) : ''; log.push('text in ' + x.parentNode?.tagName + '.' + x.parentNode?.className); } break; }
        case 3: { const c = 'c' + R(14); e.classList.toggle(c); log.push(`toggle ${c} on ${e.tagName}.${e.className}`); break; }
        case 4: { const d = decl(); e.style.cssText += ';' + d; log.push(`style ${d} on ${e.tagName}.${e.className}`); break; }
        case 5: { const h = make(3); e.insertAdjacentHTML(pick(['beforeend', 'afterbegin', 'beforebegin', 'afterend']), h); log.push('insert ' + h.slice(0, 80)); break; }
        case 6: e.remove(); log.push(`remove ${e.tagName}.${e.className}`); break;
        case 7: { const p = pick(all); if (!e.contains(p) && p.parentNode) { p.parentNode.insertBefore(e, p); log.push(`move ${e.tagName}.${e.className}`); } break; }
        case 8: e.removeAttribute('style'); log.push('no style ' + e.tagName); break;
        case 9: { const v = pick(['300px', '500px', '', '80%']); document.body.style.width = v; log.push('body width ' + v); break; }
        case 10: if ('value' in e && e.tagName !== 'LI') { e.value = phrase(3); log.push('value'); } else if (e.tagName === 'IMG') { e.width = 10 + R(80); log.push('img width'); } else { e.scrollTop = R(40); log.push('scroll'); } break;
        case 12: zz.textContent = `.never${++z}{color:red} .c${R(14)}{${R(3) ? 'outline-width:2px' : decl()}}`; log.push('sheet ' + zz.textContent); break;
        case 11: e.textContent = phrase(8); log.push(`textContent ${e.tagName}.${e.className}`); break;
      }
    }
    return log.join('; ');
  };
  const dump = () => {
    const r = [], f = x => Math.round(x * 100) / 100, box = q => [q.x, q.y, q.width, q.height].map(f).join(',');
    const w = document.createTreeWalker(document.body, 5);
    const range = document.createRange();
    while (w.nextNode()) {
      const n = w.currentNode;
      if (n.nodeType === 1) r.push(`${n.tagName}.${n.className} ${[...n.getClientRects()].map(box).join('|')} s${n.scrollWidth},${n.scrollHeight},${n.scrollTop} o${n.offsetTop},${n.offsetLeft},${n.offsetHeight}`);
      else { range.selectNodeContents(n); r.push('#' + n.data.slice(0, 20) + ' ' + [...range.getClientRects()].map(box).join('|')); if (n.length > 5) { range.setStart(n, 3); range.setEnd(n, 5); r.push('  ' + box(range.getBoundingClientRect())); } }
    }
    for (let y = 5; y < 600; y += 60) for (let x = 5; x < 800; x += 130) { const e = document.elementFromPoint(x, y); r.push(`hit ${x},${y} ${e ? e.tagName + '.' + e.className : ''}`); }
    return r;
  };
  let z = 0;
  const full = () => { document.documentElement.setAttribute('nokeep', ''); zz.textContent = zz.textContent.replace(/never[0-9]*/, 'never' + ++z) || `.never${++z}{color:red}`; document.body.offsetHeight; };
  window.F = { start, step, dump, full, check() { const a = dump(); full(); const b = dump(); document.documentElement.removeAttribute('nokeep'); for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return { html: (() => { const w = document.createTreeWalker(document.body, 5); let k = 0; while (w.nextNode()) { const n = w.currentNode; if (k === i) { let u = n.nodeType === 1 ? n : n.parentNode; const own = u.outerHTML.slice(0, 500); const up = []; while (u && u !== document.body) { const g = getComputedStyle(u); up.push(`${u.tagName}.${u.className} ${g.display} ${g.position} ${g.overflow} ${g.writingMode} ${g.contain} ${g.columnCount} ${g.float}`); u = u.parentElement; } return own + '\\n     ' + up.join('\\n     ') + '\\n' + document.head.innerHTML; } k++; if (n.nodeType === 3 && n.length > 5) k++; } })(), at: i, got: a[i], want: b[i], n: a.filter((x, j) => x !== b[j]).length }; return null; } };
}

const grids = `{
  const x = document.createElement('style');
  x.textContent = '.r1{display:grid;grid-template-columns:1fr 2fr 60px}.r1>*:nth-child(5n){grid-column:span 2}.r2{display:grid;grid-auto-flow:column;grid-template-rows:20px 30px 20px}' +
    '.r3{display:grid;grid-auto-flow:dense;grid-template-columns:repeat(4,1fr)}.r3>*:nth-child(3n){grid-column:span 3}.r4{display:grid;grid-template-columns:repeat(3,1fr)}.r4>*:nth-child(4n){grid-row:span 2}' +
    '.r5>*~*{margin-left:3px}.c1>:not([hidden])~:not([hidden]){margin-top:5px}.c2.c3>*+*{padding-left:7px}.c4>*{color:red}.c5>span~*{margin:2px}';
  document.head.append(x);
  let i = 0;
  for (const e of document.body.querySelectorAll('*')) if (e.children.length > 1 && ++i % 2) e.classList.add('r' + (1 + i % 5));
}`;
const hosts = [];
async function open(out) {
  const host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'inherit'] });
  hosts.push(host);
  let text = '';
  const browser = await chromium.connectOverCDP(await new Promise((done, fail) => {
    host.on('exit', () => fail(new Error('ks-serve did not start')));
    host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); });
  }));
  const fresh = async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent('<!doctype html><html><head></head><body></body></html>');
    return page;
  };
  return { fresh, page: await fresh() };
}
const one = await open(resolve(process.env.KS_OUT ?? join(root, 'out')));
const two = o.against && await open(resolve(o.against));
const seeds = o.only ? [Number(o.only)] : Array.from({ length: Number(o.pages) }, (_, i) => Number(o.seed) + i);
let steps = 0, wrong = 0, pictures = 0, crashed = 0;
for (const seed of seeds) {
  try {
    for (const b of two ? [one, two] : [one]) await b.page.evaluate(`(${inPage})(${seed}); F.start(); ${o.grids ? grids : ''}; F.full()`);
    for (let i = 0; i < Number(o.steps); i++) {
      const log = await one.page.evaluate('F.step()');
      if (two) await two.page.evaluate('F.step()');
      if (o.verbose) console.log(seed, i, log);
      const shot = o.shots && await one.page.screenshot();
      let diff;
      if (two) {
        const [a, b] = [await one.page.evaluate('F.dump()'), await two.page.evaluate('F.dump()')];
        const at = a.findIndex((line, k) => line !== b[k]);
        if (at >= 0) diff = { got: a[at], want: b[at] };
      } else diff = await one.page.evaluate('F.check()');
      steps++;
      if (diff) {
        wrong++;
        console.log(`seed ${seed} step ${i}: ${log.slice(0, 200)}\n   got  ${diff.got}\n   want ${diff.want}`);
        if (o.only && diff.html) console.log(diff.html);
        break;
      }
      if (shot && !shot.equals(await (two || one).page.screenshot())) { pictures++; console.log(`seed ${seed} step ${i}: PICTURE ${log.slice(0, 200)}`); break; }
    }
  } catch (e) {
    crashed++;
    console.log(`seed ${seed}: ${String(e).slice(0, 200)}`);
    for (const b of two ? [one, two] : [one]) { await b.page.close().catch(() => {}); b.page = await b.fresh(); }
  }
}
console.log(`${seeds.length} pages, ${steps} steps: ${wrong} wrong, ${pictures} wrong pictures, ${crashed} stopped by an error`);
for (const host of hosts) { host.removeAllListeners('exit'); host.kill(); }
process.exit();
