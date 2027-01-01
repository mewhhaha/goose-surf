// Boxes also stay on pages with containers that are queried, with columns, first
// letters, anchor names, ruby or formulas, and in tables.
// Every page here is opened twice and changed step by step in the same way. One
// of the two has a foreignObject beside its body, with which nothing stays from
// one layout to the next. Both have to say the same after each step. KS_HOST
// names a native host; without it the Node host runs. --seed 1000 --pages 500
// tries other pages, --only NAME those of one kind.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';

const {values: opt} = parseArgs({options: {seed: {type: 'string', default: '1'}, pages: {type: 'string', default: '15'}, only: {type: 'string'}}});
const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// Rules for the classes f0 to f5, which are what a page of this kind is about.
const kinds = {
  containers: `.f0{container-type:inline-size}.f1{container:side/size;height:90px}.f2{width:50cqw;font-size:max(9px,4cqw)}.f3{height:30cqh}
    @container (min-width:250px){.f4{display:flex;padding:5px}.f5::before{content:"wide "}.f2+*{margin:7px}}
    @container side (max-height:80px){.f4{font-size:20px}.f5{display:none}}@container (max-width:120px){.f0{float:left;width:60%}.f3{position:absolute}}`,
  columns: `.f0{columns:2}.f1{column-width:90px;height:80px}.f2{columns:3;column-gap:4px;max-height:90px}.f3{column-span:all}.f4{break-inside:avoid;break-before:column}.f5{columns:2;column-fill:auto;height:120px;column-rule:2px solid}.f5::before{content:"some words";columns:2;display:block}`,
  letters: `.f0::first-letter{font-size:2em}.f1::first-letter{float:left;font-size:30px}.f2::first-letter{color:red}.f3>*::first-letter{font-weight:bold;padding:3px}
    .f4:first-child::first-letter{font-size:9px}.f5::first-letter{margin:4px;text-transform:uppercase}.f5::before{content:"b"}`,
  anchors: `.f0{anchor-name:--a}.f1{anchor-name:--b}.f2{anchor-name:--a;position:relative}.f4{anchor-name:--b;columns:2}
    .f3:is(.c1,.c2,.c3){position:absolute;left:anchor(--a right,3px);top:anchor(--b bottom,9px);width:anchor-size(--a width,60px)}`,
  ruby: `.f0{display:ruby}.f1{display:ruby-text}.f2{display:block ruby}.f3{display:ruby-base}.f4{ruby-position:under;ruby-align:center}.f5{display:ruby-text-container}`,
  math: `.f0{line-height:2}.f1{font-size:22px}.f2{display:block math}.f3{display:math}.f4{direction:rtl}.f5{font-style:italic}`,
  tables: `td{padding:2px}.f0{height:60px}.f1{vertical-align:middle;padding:3%}.f2{width:40%}.f3{height:30%;vertical-align:bottom}.f4{font-size:22px;vertical-align:top}.f5{width:90px;white-space:nowrap}
    table.f0{border-collapse:collapse}table.f1{table-layout:fixed;width:300px}table.f2{direction:rtl}table.f3{height:300px}table.f4{border-spacing:3px 7px}tr.f5{visibility:collapse}col.f0{visibility:collapse}tbody.f1{height:200px}`,
};
const text = 'some words that take more than one line';
const flex = '<div style="display:flex"><p>a</p><p>b</p></div>';
const rows = flex.repeat(3);
// t and u are the elements with these ids.
const cases = {
  containers: {
    'a query beside the change': [`<style>.w{container-type:inline-size}@container (min-width:300px){b{padding:9px}}</style>${rows}<div class=w id=u style="width:400px"><b>a</b></div><div style="display:flex"><p id=t>a</p><p>${text}</p></div>`,
      't.textContent="longer text"', 'u.style.width="200px"', 't.textContent="b"', 'u.style.width="350px"', 'u.remove()'],
    'a container goes by another': [`<style>.w{container-type:inline-size}@container (min-width:300px){.w .w{width:120px}}@container (max-width:150px){b{display:block;height:44px}}</style>${rows}<div class=w id=t style="width:400px"><div class=w id=u><b>a</b><p>${text}</p></div></div>`,
      't.style.width="250px"', 'u.append("more")', 't.style.width="310px"', 'u.style.padding="9px"', 't.before("more")'],
    'units of containers': [`<style>.w{container-type:size;height:100px}i{display:block;width:50cqw;height:20cqh}</style>${rows}<div class=w id=t><i></i><div style="display:flex"><i></i><p>${text}</p></div></div><i id=u></i>`,
      't.style.height="200px"', 't.style.width="50%"', 'u.textContent="a"', 't.style.containerType="normal"', 't.style.containerType="inline-size"'],
    'pseudo-elements with the letters of their element': [`<style>.w{container-type:inline-size}.s{font-feature-settings:"liga" 0}.s::before{content:"fi "}@container (min-width:300px){b{padding:9px}}</style>${rows}<div class=w id=u style="width:400px"><b>a</b></div><p class=s id=t>a</p><select style="appearance:base-select;font-variation-settings:normal"><option>c</select>`,
      't.textContent="fi"', 'u.style.width="200px"', "t.style.fontFeatureSettings='\"smcp\"'", 'u.style.width="350px"', 't.style.fontSize="30px"', 't.className=""', 'u.style.width="200px"'],
    'parts that differ, and letters that come from further up': [`<style>.w{container-type:inline-size}p{margin:0}.s{font-feature-settings:"kern" 0}.a::before,.q::before{content:"AVAVAV"}
      @container (min-width:300px){.a::after{content:"AVAVAVAVAV";display:block}.k{font-feature-settings:"kern" 0}.k::before{content:"AVAVAV"}}@container (max-width:150px){.a::before{font-feature-settings:"kern"}}</style>${flex.repeat(40)}
      <div class=w id=u style="width:400px"><div class=s id=t><p class="s a">AV<b>AV</b></p><p class=q><i>AVAV</i></p><p class=a>AV</p></div><p class="k q">AVAV</p></div><p class="s q">AVAV</p>`,
      'u.style.width="200px"', 'u.style.width="100px"', 't.className=""', 'u.style.width="400px"', 't.className="s"', 't.after(t.lastChild)', 'u.style.width="140px"', 't.style.fontKerning="none"', 'u.style.width="310px"', 't.remove()', 'u.style.width="200px"'],
    'the first query comes later': [`${rows}<div id=t style="container-type:inline-size"><b>a</b></div><p id=u>${text}</p>`,
      'u.textContent="b"', 'document.head.append(Object.assign(document.createElement("style"),{textContent:"@container (min-width:9px){b{display:block;height:33px}}"}))', 'u.textContent="c"', 't.style.width="5px"', 'document.head.lastChild.remove()'],
  },
  columns: {
    'columns beside the change': [`${rows}<div id=u style="columns:2"><p>${text}</p><div style="display:flex"><p>a</p><p>b</p></div><p>${text}</p></div><div style="display:flex"><p id=t>a</p><p>${text}</p></div>`,
      't.textContent="longer text"', 'u.firstChild.textContent="b"', 't.style.width="90px"', 'u.style.columns="3 40px"', 't.textContent="b"', 'u.style.columns="auto"', 't.textContent="c"', 'u.style.columnWidth="99px"'],
    'what goes across all columns': [`${rows}<div id=u style="columns:2"><div><p>${text}</p><p id=t style="column-span:all">a</p><p>${text}</p></div><p>b</p></div><p>c</p>`,
      'u.nextSibling.textContent="longer"', 't.textContent="b"', 't.style.columnSpan="none"', 'u.nextSibling.textContent="d"', 't.style.columnSpan="all"', 'u.before("a")', 'u.lastChild.remove()'],
    'columns in columns, and what is positioned': [`${rows}<div style="position:relative;columns:2"><div id=u style="columns:2;height:50px"><p>${text}</p><i style="position:absolute;right:0;top:9px">a</i></div><p>${text}</p></div><p id=t>a</p>`,
      't.textContent="longer text"', 'u.style.height="90px"', 't.style.position="absolute"', 'u.lastChild.textContent="b"', 'u.style.columns=""'],
    'columns of a pseudo-element': [`<style>.x::before{content:"${text}";display:block;columns:2;width:200px}</style>${rows}<div id=u class=x>a</div><p id=t>a</p>`,
      't.textContent="longer text"', 'u.append("b")', 'u.className=""', 't.textContent="b"', 'u.className="x"', 't.className="x"'],
    'columns in the top layer': [`${rows}<dialog id=u style="columns:2;width:300px"><div style="display:flex"><p>${text}</p></div><p>${text}</p></dialog><p id=t>a</p>`,
      'u.showModal()', 't.textContent="longer text"', 'u.lastChild.textContent="b"', 't.textContent="b"', 'u.close()'],
    'columns in what is measured': [`${rows}<div style="display:flex"><div id=u style="columns:2 60px"><p>${text}</p></div><table><tr><td><div style="columns:2"><p>${text}</p></div><td id=t>b</table></div>`,
      't.textContent="longer text"', 'u.append("more")', 't.style.width="90px"', 'u.parentNode.style.display="grid"', 't.textContent=""'],
  },
  letters: {
    'beside a first letter': ['<style>h1::first-letter{font-size:3em}</style><h1 id=u>Title of it</h1><p id=t>a</p><div>some<p>more</p></div>',
      't.textContent="b"', 'u.textContent="Other"', 't.append("c")', 'u.firstChild.data=""', 'u.append("(new)")', 'u.prepend(document.createElement("b"))', 'u.firstChild.textContent="Q"', 't.before(u.cloneNode(true))'],
    'only the letter is another': ['<style>.a::first-letter{font-size:3em}.a.b::first-letter{color:red;float:left}p:first-child::first-letter{font-size:9px}</style><div><p id=u>words</p></div><div><p>more</p></div><p id=t>a</p>',
      't.textContent="b"', 'u.className="a"', 'u.className="a b"', 't.textContent="c"', 'u.className="a"', 'u.className=""', 'u.before("x")', 'u.before(document.createElement("i"))', 'u.previousSibling.remove()', 'document.querySelector("style").sheet.insertRule("#t::first-letter{font-size:40px}")', 't.textContent="d"', 'document.querySelector("style").sheet.deleteRule(0)'],
    'a letter in a box that stays': ['<style>.a::first-letter{font-size:3em}</style><div class=a><img id=u width=9 height=9><section><p>words in it</p></section></div><p id=t>a</p>',
      't.textContent="b"', 'u.remove()', 't.textContent="c"', 'document.querySelector("section").before("Z")', 'document.querySelector("section").before(u)', 'document.querySelector(".a").firstChild.remove()', 'document.querySelector("section").prepend("Y")', 'document.querySelector("p").className="a"'],
  },
  anchors: {
    'names that are asked for later': ['<style>.a{anchor-name:--a;width:90px}.b{anchor-name:--a;margin-left:30px;width:50px}.p{position:absolute;left:anchor(--a right);top:anchor(--a top)}</style><p class=a>one</p><p id=u>two</p><p id=t>a</p><i id=v>v</i>',
      't.textContent="b"', 't.style.height="50px"', 'v.className="p"', 't.style.height="20px"', 'u.className="b"', 'u.style.width="80px"', 'v.className=""', 't.textContent="c"', 'v.className="p"', 'document.querySelector(".a").remove()'],
    'a place that is a name later': ['<style>.a{anchor-name:--a;width:90px}</style><p class=a>one</p><p id=u class=a style="margin-left:30px">two</p><p id=t>a</p><i id=v style="position:absolute;left:3px;top:4px">v</i>',
      'document.querySelector("p").textContent="1"', 'document.querySelector("p").before(document.querySelector("p").cloneNode(true))', 'v.style.left="anchor(--a right)"', 'v.style.left="9px"', 'document.querySelector("p").textContent="2"', 'v.style.cssText="position:absolute;position-anchor:--a;position-area:right"', 'u.remove()'],
  },
  ruby: {
    'beside ruby': ['<p id=u>words <ruby>base<rt>text over it</rt></ruby> and more <b>of them</b></p><p id=t>a</p>',
      't.textContent="b"', 'u.lastChild.textContent="those"', 'u.querySelector("rt").textContent="x"', 't.textContent="c"', 'u.firstChild.data="other words "', 'u.querySelector("ruby").append("more",document.createElement("rt"))', 'u.querySelector("ruby").remove()', 't.textContent="d"', 't.innerHTML="<b>k</b><i style=display:ruby-text>over</i><b>l</b>"', 't.firstChild.textContent="long word"', 't.children[1].style.display=""', 't.children[1].style.display="ruby-base"'],
  },
  math: {
    'beside a formula': ['<p id=u>so <math><mfrac><mi>x</mi><msqrt><mn>2</mn></msqrt></mfrac><mo>+</mo><mi>y</mi></math> it is</p><math display=block><mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr></mtable></math><p id=t>a</p>',
      't.textContent="b"', 'u.firstChild.data="then "', 'u.querySelector("mn").textContent="345"', 't.textContent="c"', 'document.querySelector("mtd").textContent="k"', 'u.style.fontSize="30px"', 'document.querySelector("mtr").remove()', 'u.querySelector("math").remove()', 't.append(document.createElementNS("http://www.w3.org/1998/Math/MathML","mfrac"))', 'u.textContent="d"'],
  },
  tables: {
    'a cell of many': [`<table id=u style="width:400px">${'<tr><td>a</td><td><p style="margin:4px">some words</p></td><td>c</td></tr>'.repeat(9)}</table>`,
      'u.rows[4].cells[1].textContent="b"', 'u.rows[5].cells[0].textContent="supercalifragilistic"', 'u.rows[5].cells[0].textContent="a"', 'u.rows[3].cells[2].style.fontSize="40px"', 'u.rows[3].cells[2].style.fontSize=""',
      'u.rows[2].remove()', 'u.insertRow(3).innerHTML="<td>x<td>y<td>z"', 'u.rows[1].cells[0].rowSpan=3', 'u.rows[6].cells[0].textContent="b"', 'u.rows[1].cells[0].rowSpan=1', 'u.rows[7].cells[0].colSpan=2', 'u.style.width="300px"'],
    'rows that share out a height': [`<div style="display:flex"><table id=u style="height:400px">${'<tr><td>a</td><td>b</td></tr>'.repeat(6)}</table><p id=t>a</p></div>`,
      't.textContent="b"', 'u.rows[2].cells[0].textContent="b"', 'u.rows[2].cells[0].style.height="90px"', 'u.rows[4].cells[0].textContent="c"', 'u.style.height="500px"', 'u.deleteRow(0)', 'u.rows[1].style.height="50%"', 'u.style.height=""'],
    'cells on one line': [`<table id=u>${'<tr><td>a</td><td style="font-size:30px">b</td><td style="vertical-align:middle">c<br>d</td></tr>'.repeat(5)}</table><p id=t>a</p>`,
      'u.rows[2].cells[0].style.paddingTop="30px"', 'u.rows[3].cells[0].textContent="x"', 'u.rows[1].cells[0].style.verticalAlign="bottom"', 'u.rows[2].cells[0].style.paddingTop=""', 'u.append(u.rows[0])', 'u.tBodies[0].append(u.rows[0])', 'u.createTHead().append(u.rows[2])', 'u.rows[3].cells[1].textContent="yy"'],
    'cells of several rows at the end': [`<table id=u style="width:300px">${'<tr><td>a</td><td>b</td></tr>'.repeat(3)}<tr><td rowspan=3 style="vertical-align:bottom">c</td><td>d</td></tr></table>`,
      'u.insertRow().innerHTML="<td>x"', 'u.insertRow().innerHTML="<td style=height:50px>y"', 'u.rows[1].cells[0].textContent="b"', 'u.deleteRow(4)', 'u.deleteRow(4)', 'u.append(document.createElement("tbody"))', 'u.tBodies[1].append(u.rows[3])', 'u.tBodies[0].append(u.rows[3])'],
    'cells that ask for a share': [`<table id=u style="height:300px">${'<tr><td>a</td><td style="display:block;height:30%">b</td><td><p style="height:50%;margin:0;overflow:auto">c</p></td></tr>'.repeat(4)}</table><p id=t>a</p>`,
      't.textContent="b"', 'u.rows[2].cells[0].textContent="b"', 'u.rows[1].cells[0].style.height="80px"', 'u.rows[2].cells[0].textContent="c"', 'u.style.height="350px"', 'u.style.height=""'],
    'rows that go to another table': [`<table id=t style="width:300px">${'<tr><td>a</td><td>b</td></tr>'.repeat(4)}</table><table id=u style="width:200px">${'<tr><td>c</td><td>d</td></tr>'.repeat(4)}</table>`,
      'u.tBodies[0].insertBefore(t.rows[1],u.rows[1])', 't.rows[1].cells[0].textContent="b"', 't.tBodies[0].insertBefore(u.rows[1],t.rows[1])', 'u.style.width="300px"', 'u.tBodies[0].insertBefore(t.rows[2],u.rows[2])', 'u.style.borderCollapse="collapse"', 'u.rows[1].cells[0].textContent="b"', 'u.style.borderCollapse=""'],
  },
};

function tools(still) {
  if (still) document.documentElement.insertAdjacentHTML('beforeend', '<svg style="position:absolute;width:0;height:0"><foreignObject width="1" height="1"></foreignObject></svg>');
  const f = x => Math.round(x * 50) / 50;
  const rects = q => [...q.getClientRects()].map(r => [r.x, r.y, r.width, r.height].map(f).join()).join(' ');
  window.look = () => {
    const out = [], walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    document.body.offsetHeight;
    while (walk.nextNode()) {
      const n = walk.currentNode;
      if (n.nodeType === 3) { const r = document.createRange(); r.selectNodeContents(n); out.push(`"${n.data.slice(0, 9)}" ${rects(r)}`); continue; }
      out.push(`${n.localName}.${n.className} ${rects(n)} scroll ${[n.scrollWidth, n.scrollHeight, n.scrollLeft, n.scrollTop]} client ${[n.clientWidth, n.clientHeight]}`);
    }
    for (let y = 4; y < 400; y += 45) for (let x = 4; x < 600; x += 90) out.push(`at ${x},${y} ${document.elementFromPoint(x, y)?.localName}`);
    return out;
  };
}

// A page made of the seed, which `change` changes.
function random(seed, rules, kind) {
  const tables = kind === 'tables';
  let s = seed * 7919 + 13;
  const R = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; };
  const pick = a => a[R(a.length)];
  const phrase = n => Array.from({length: 1 + R(n)}, () => pick('a the fox jumps over lazy dogs unbelievably far supercalifragilistic'.split(' '))).join(' ');
  const values = {
    display: 'flex grid block inline-block inline none flow-root table', width: 'auto 50% 120px 300px', height: 'auto 50% 60px 150px', padding: '0 4px 2%', margin: '0 6px -5px auto 4%', 'margin-top': '20px 0', 'margin-bottom': '20px 0',
    border: '0 1px_solid_red', flex: '1 none', 'flex-direction': 'row column', 'align-items': 'center stretch baseline', gap: '0 9px', 'grid-template-columns': '1fr_1fr auto_1fr', overflow: 'hidden auto visible',
    'font-size': '12px 18px', 'white-space': 'nowrap normal', 'text-align': 'center right', float: 'left right none', clear: 'both none', position: 'relative absolute static', top: '3px auto', right: '5px auto', transform: 'translate(3px) none', 'min-height': '0 50px', color: 'red blue',
  };
  const style = () => { const k = pick(Object.keys(values)); return `${k}:${pick(values[k].split(' ')).replaceAll('_', ' ')}`; };
  const attrs = () => ` class="${R(3) ? '' : 'f' + R(6)} c${R(9)}"` + (R(3) ? '' : ` style="${style()}"`);
  const kids = d => Array.from({length: 1 + R(4)}, () => make(d + 1)).join('');
  const span = () => R(6) ? '' : ` ${pick(['rowspan', 'colspan'])}=${2 + R(2)}`;
  const line = (n, d) => `<tr${attrs()}>${Array.from({length: n}, () => `<td${attrs()}${span()}>${R(8) ? phrase(3) : kids(d + 1)}</td>`).join('')}</tr>`;
  const grid = d => { const n = 2 + R(2), rows = () => Array.from({length: 2 + R(4)}, () => line(n, d + 1)).join('');
    return `<table${attrs()}>${R(4) ? '' : `<col${attrs()}><col${attrs()}>`}${R(3) ? '' : `<thead>${rows()}</thead>`}<tbody${attrs()}>${rows()}</tbody>${R(3) ? '' : `<tbody>${rows()}</tbody>`}</table>`; };
  const make = d => {
    if (tables && d < 3 && R(3) === 0) return grid(d + 1);
    const k = R(d > 3 ? 4 : 12);
    if (k < 3) return phrase(9) + ' ';
    if (k === 3) return `<b${attrs()}>${phrase(4)}</b> `;
    if (k === 4) return `<ol${attrs()}>${Array.from({length: 1 + R(3)}, () => `<li${attrs()}>${kids(d)}</li>`).join('')}</ol>`;
    if (k === 5) return `<table${attrs()}>${Array.from({length: 1 + R(3)}, () => `<tr><td${attrs()}>${kids(d)}</td><td>${phrase(3)}</td></tr>`).join('')}</table>`;
    if (k === 6 && kind === 'ruby') return `<ruby${attrs()}>${phrase(2)}<rt${attrs()}>${phrase(2)}</rt>${R(2) ? '' : `${phrase(1)}<rt>${phrase(3)}</rt>`}</ruby>${R(2) ? ' ' : ''}`;
    if (k === 6 && kind === 'math') return `<math${attrs()}${R(3) ? '' : ' display=block'}>${pick(['<mfrac><mi>x</mi><mn>12</mn></mfrac>', '<msup><mi>e</mi><mn>2</mn></msup><mo>=</mo>', '<mtable><mtr><mtd><mi>a</mi></mtd><mtd><mn>1</mn></mtd></mtr></mtable>'])}<msqrt${attrs()}><mi>y</mi></msqrt></math>`;
    if (k === 6) return pick([`<button${attrs()}>${phrase(2)}</button>`, `<img width=30 height=20${attrs()}>`, '<br>']);
    return `<div style="display:${pick(['flex', 'grid', 'block', 'block'])}"${attrs().replace(/ style.*/, '')}>${kids(d)}</div>`;
  };
  document.head.innerHTML = `<style>body{font:14px/1.3 Arial}${Array.from({length: 9}, (_, i) => `.c${i}{${style()};${style()}}`).join('')}${rules}</style>`;
  document.body.innerHTML = `<div style="display:flex">${make(0)}</div>${kids(0)}<div class=f${R(6)}>${kids(0)}</div>${kids(0)}`;
  window.change = () => {
    const all = [...document.body.querySelectorAll('*')], e = pick(all), k = R(14);
    if (!e) { document.body.append(phrase(3), document.createElement('p')); return 'refill'; }
    if (tables && R(3) === 0) {
      const rows = [...document.querySelectorAll('tr')], row = pick(rows), other = pick(rows), what = R(6);
      if (!row) return 'no rows';
      if (what === 0) { row.insertAdjacentHTML('afterend', line(1 + R(3), 3)); return 'a row more'; }
      if (what === 1) { row.remove(); return 'a row less'; }
      if (what === 2) { if (!row.contains(other)) other.before(row); return 'a row moved'; }
      const cell = pick([...row.cells]);
      if (!cell) return 'no cells';
      if (what === 3) { cell[pick(['rowSpan', 'colSpan'])] = 1 + R(3); return 'another span'; }
      cell.textContent = phrase(4); return 'a cell';
    }
    if (k > 11) {
      const last = document.head.lastChild;
      if (last !== document.head.firstChild && R(3) === 0) { last.remove(); return 'a sheet less'; }
      const rule = `${pick(['.none', `.c${R(9)}`, `.f${R(6)}`, `.f${R(6)}>*`])}{${style()}}`;
      document.head.append(Object.assign(document.createElement('style'), {textContent: rule}));
      return rule;
    }
    if (k < 4) {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), texts = [];
      while (walk.nextNode()) texts.push(walk.currentNode);
      if (texts.length) pick(texts).data = R(6) ? phrase(9) : '';
      return 'text';
    }
    if (k < 6) { const c = 'f' + R(6); e.classList.toggle(c); return `${c} of ${e.localName}`; }
    if (k < 8) { const d = style(); e.style.cssText += ';' + d; return `${d} on ${e.localName}`; }
    if (k === 8) { e.insertAdjacentHTML(pick(['beforeend', 'afterbegin', 'beforebegin', 'afterend']), make(2)); return `more at ${e.localName}`; }
    if (k === 9) { e.remove(); return `no ${e.localName}`; }
    if (k === 10) { e.scrollTop = R(40); return 'scrolled'; }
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
  const open = async (body, still) => {
    const page = await browser.newPage({viewport: {width: 640, height: 480}});
    await page.setContent(`<!DOCTYPE html><body>${body}`);
    await page.evaluate(`(${tools})(${still})`);
    return page;
  };
  // The same pixels can be written in more than one way.
  const blank = await browser.newPage();
  const same = (...files) => blank.evaluate(async files => {
    const [a, b] = await Promise.all(files.map(async x => {
      const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + x)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d');
      canvas.drawImage(image, 0, 0);
      return canvas.getImageData(0, 0, image.width, image.height).data;
    }));
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }, files.map(x => x.toString('base64')));
  const wrong = [];
  // Runs the same script in both pages. It gives a list of [what was done, what the page says].
  const compare = async (name, body, script, picture) => {
    const pages = await Promise.all([open(body, false), open(body, true)]);
    const [kept, want] = await Promise.all(pages.map(p => p.evaluate(script)));
    const at = want.findIndex(([, said], i) => said.join('\n') !== kept[i][1].join('\n'));
    if (at >= 0) {
      const line = want[at][1].findIndex((x, i) => x !== kept[at][1][i]);
      wrong.push(`${name}, after ${want.slice(0, at + 1).map(x => x[0]).join(', ')}:\n${kept[at][1][line]}\n  is from scratch\n${want[at][1][line]}`);
    } else if (picture) {
      const [a, b] = await Promise.all(pages.map(p => p.screenshot()));
      if (!a.equals(b) && !await same(a, b)) wrong.push(`${name}: another picture`);
    }
    await Promise.all(pages.map(p => p.close()));
  };
  let count = 0;
  const wanted = name => !opt.only || opt.only.split(',').includes(name);
  for (const [kind, list] of Object.entries(cases)) for (const [name, [body, ...changes]] of Object.entries(list)) {
    if (!wanted(kind)) continue;
    count++;
    await compare(name, body, `{ const t = document.getElementById('t'), u = document.getElementById('u'), v = document.getElementById('v'), out = [['nothing', look()]];
      ${changes.map(c => `${c}; out.push([${JSON.stringify(c)}, look()]);`).join('\n')} out; }`, true);
  }
  for (const [kind, rules] of Object.entries(kinds)) for (let seed = +opt.seed; seed < +opt.seed + +opt.pages; seed++) {
    if (!wanted(kind)) continue;
    await compare(`${kind}, page ${seed}`, '', `{ (${random})(${seed}, ${JSON.stringify(rules)}, '${kind}'); const out = [['nothing', look()]];
      for (let i = 0; i < 16; i++) out.push([change(), look()]); out; }`, seed % 8 === 0);
  }
  assert.deepEqual(wrong, [], `${wrong.length} differ\n${wrong.join('\n')}`);

  // One text beside many rows takes a small part of the time of the whole page.
  const times = [];
  const beside = {containers: '<style>.w{container-type:inline-size}@container (min-width:300px){b{color:red}}</style><div class=w>x</div>', columns: '<div style="columns:2">a<br>b</div>', ruby: '<p>a <ruby>b<rt>c</rt></ruby></p>', math: '<p><math><mfrac><mi>x</mi><mi>y</mi></mfrac></math></p>',
    letters: '<style>h1::first-letter{font-size:2em}</style><h1>Title</h1>', anchors: '<p style="anchor-name:--a">a</p>',
    tables: `<table>${'<tr><td>name</td><td>a</td><td>some text of a message</td></tr>'.repeat(700)}<tr><td id=t>a</td></tr>${'<tr><td>name</td><td>a</td><td>some text of a message</td></tr>'.repeat(700)}</table>`};
  for (const [kind, body] of Object.entries(beside)) {
    if (!wanted(kind)) continue;
    const page = await open(kind === 'tables' ? body : `${body}<main>${'<div style="display:flex;padding:4px"><b>name</b><p>some text of a message</p></div>'.repeat(1500)}</main><p id=t>a</p>`, false);
    const [few, all] = await page.evaluate(`{
      const t = document.getElementById('t'), time = f => { const list = []; for (let i = 0; i < 25; i++) { const from = performance.now(); f(i); document.body.offsetHeight; list.push(performance.now() - from); } return Math.min(...list); };
      document.body.offsetHeight;
      [time(i => t.textContent = 'text ' + i), time(i => document.body.style.zoom = 1.1 - i % 2 / 10)];
    }`);
    assert.ok(few < all / (kind === 'tables' ? 5 : 2), `${kind}: a text takes ${few.toFixed(1)} ms, the whole page ${all.toFixed(1)}`);
    times.push(`${kind} ${few.toFixed(1)} of ${all.toFixed(1)} ms`);
    await page.close();
  }
  await browser.close();
  console.log(`ok: ${count} cases and ${opt.pages} random pages of each kind; a text beside ${times.join(', ')}`);
} finally {
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGTERM');
  await exited;
}
