// :hover, :active and :focus-within hold for all that an element is shown in:
// slots, and the hosts of the shadow trees around it. When the pointer or the
// focus moves across the border of a shadow tree, that and no more is styled
// again. Each step has to give the styles that a full pass gives.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  // What a sheet asks for counts until the page goes, so each gets a new one.
  let page;
  const show = async (css, html) => {
    await page?.close();
    page = await browser.newPage();
    await page.setContent(`<!doctype html><style>*{margin:0}html,body{width:300px}[id],::part(p),::slotted(*){display:block;min-height:20px}${css}</style>${html}`);
    await page.evaluate(() => {
      globalThis.all = (root = document, out = []) => {
        for (const e of root.querySelectorAll('[id]')) { out.push(e); if (e.shadowRoot) all(e.shadowRoot, out); }
        return out;
      };
      globalThis.$ = id => all().find(e => e.id === id);
    });
  };
  const tree = (id, css, html, light = '', attrs = '') =>
    `<div id=${id} ${attrs}><template shadowrootmode=open><style>[id]{display:block;min-height:20px}${css}</style>${html}</template>${light}</div>`;
  // Which elements with an id are red? Then a change of the root styles all again.
  const red = async (what, wanted) => {
    const [now, full] = await page.evaluate(() => {
      const read = () => all().filter(e => getComputedStyle(e).backgroundColor === 'rgb(255, 0, 0)').map(e => e.id).join();
      const now = read();
      document.documentElement.toggleAttribute('data-again');
      return [now, read()];
    });
    assert.equal(now, full, `${what}: like a full pass`);
    assert.equal(now, wanted, what);
  };
  // The pointer goes to the middle of an element, or off the page.
  const point = async id => {
    const at = id ? await page.evaluate(id => { const r = $(id).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, id) : [700, 500];
    await page.mouse.move(...at);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  const focus = id => page.evaluate(id => id ? $(id).focus() : document.activeElement?.blur(), id);
  const paint = 'background:red';

  // Name, sheet, page, and what is red with the pointer on each of the elements.
  const cases = [
    ['around the host', `.w:hover{${paint}}`, '<div id=w class=w>' + tree('h', '', '<b id=x>x</b>') + '<b id=y>y</b></div><p id=z>z</p>', {x: 'w', y: 'w', z: '', '': ''}],
    ['the host', `#h:hover{${paint}}`, tree('h', '', '<b id=x>x</b>') + '<p id=z>z</p>', {x: 'h', z: '', '': ''}],
    [':host(:hover)', '', tree('h', `:host(:hover){${paint}}`, '<b id=x>x</b>') + '<p id=z>z</p>', {x: 'h', z: ''}],
    [':host(:hover) below', '', tree('h', `:host(:hover) .y{${paint}}`, '<b id=x>x</b><i><b id=y class=y>y</b></i>') + '<p id=z>z</p>', {x: 'y', z: '', y: 'y', '': ''}],
    [':host:not(:hover) below', '', tree('h', `:host(:not(:hover)) .y{${paint}}`, '<b id=x>x</b><i><b id=y class=y>y</b></i>') + '<p id=z>z</p>', {x: '', z: 'y'}],
    [':host-context(:hover)', '', '<div id=w class=w>' + tree('h', `:host-context(.w:hover) .y{${paint}}`, '<b id=x>x</b><b id=y class=y>y</b>') + '<b id=u>u</b></div><p id=z>z</p>', {u: 'y', x: 'y', z: ''}],
    ['two trees', `#h:hover{${paint}}`, tree('h', `#in:hover{${paint}}:host(:hover) .y{${paint}}`, tree('in', `:host(:hover) .x{${paint}}`, '<b id=x class=x>x</b>') + '<b id=y class=y>y</b>') + '<p id=z>z</p>', {x: 'h,in,x,y', y: 'h,y', z: ''}],
    ['what is in a slot', '', tree('h', `.s:hover,slot:hover{${paint}}.s:hover + .y{${paint}}`, '<div id=s class=s><slot id=t></slot></div><b id=y class=y>y</b>', '<b id=x>x</b>') + '<p id=z>z</p>', {x: 's,t,y', y: '', z: ''}],
    ['one slot of two', '', tree('h', `.s:hover{${paint}}`, '<div id=s class=s><slot></slot></div><div id=r class=s><slot name=n></slot></div>', '<b id=x>x</b><b id=y slot=n>y</b>') + '<p id=z>z</p>', {x: 's', y: 'r', z: ''}],
    ['::slotted', '', tree('h', `::slotted(:hover){${paint}}.s:hover ::slotted(.y){${paint}}`, '<div id=s class=s><slot></slot></div>', '<b id=x>x</b><b id=y class=y>y</b>') + '<p id=z>z</p>', {x: 'x,y', y: 'y', z: ''}],
    ['a slot passed on', '', tree('h', `.s:hover{${paint}}`, '<div id=s class=s>' + tree('in', `.r:hover{${paint}}:host(:hover) .q{${paint}}`, '<div id=r class=r><slot></slot></div><b id=q class=q>q</b>', '<slot></slot>') + '</div>', '<b id=x>x</b>') + '<p id=z>z</p>', {x: 's,r,q', q: 's,q', z: ''}],
    ['parts', `#h::part(p):hover{${paint}}#g:hover::part(p){${paint}}`, tree('h', '', '<b id=x part=p>x</b><b id=y part=p>y</b>') + tree('g', '', '<b id=u part=p>u</b><b id=v>v</b>') + '<p id=z>z</p>', {x: 'x', y: 'y', v: 'u', u: 'u', z: ''}],
    ['a part of a part', `#h:hover::part(q){${paint}}`, tree('h', '', tree('in', '', '<b id=x part=p>x</b><b id=y>y</b>', '', 'exportparts=p:q')) + '<p id=z>z</p>', {y: 'x', z: ''}],
    ['beside a host', `.w:hover + #h{${paint}}.w:hover + #h::part(p){${paint}}`, '<div id=w class=w>' + tree('in', '', '<b id=x>x</b>') + '</div>' + tree('h', '', '<b id=y part=p>y</b>') + '<p id=z>z</p>', {x: 'h,y', y: '', z: ''}],
    ['a drawing', '', tree('h', `:host(:hover) .y,.x:hover,.i:hover + .y + .y{${paint}}`, '<svg id=i class=i width=100 height=20><g id=g class=x><rect id=x class=x width=100 height=20 /></g></svg><b id=y class=y>y</b><b id=v class=y>v</b>') + '<p id=z>z</p>', {x: 'g,x,y,v', y: 'y,v', z: ''}],
    ['a copy in a drawing', `.w:hover{${paint}}`, '<svg id=w class=w width=100 height=20><defs><rect id=r width=100 height=20 /></defs><use id=x href=#r /></svg><p id=z>z</p>', {x: 'w', z: ''}],
    ['details', `.w:hover,.w:hover .y{${paint}}.w:hover::details-content{color:blue}`, '<details id=w class=w open><summary id=x>x</summary><b id=y class=y>y</b></details><p id=z>z</p>', {x: 'w,y', y: 'w,y', z: ''}],
    ['deep', `.w:hover{${paint}}`, '<div id=w class=w>' + '<i>'.repeat(300) + tree('h', `:host(:hover){${paint}}`, '<u>'.repeat(200) + '<b id=x>x</b>') + '</div><p id=z>z</p>', {x: 'w,h', z: ''}],
  ];
  for (const [name, css, html, seen] of cases) {
    await show(css, html);
    for (const [id, wanted] of Object.entries(seen)) { await point(id); await red(`${name}, on ${id || 'nothing'}`, wanted); }
  }

  await show(`.w:active{${paint}}`, '<div id=w class=w>' + tree('h', `:host(:active) .y{${paint}}`, '<b id=x>x</b><b id=y class=y>y</b>') + '</div>');
  await point('x');
  await page.mouse.down();
  await red('held down', 'w,y');
  await page.mouse.up();
  await red('let go', '');

  // The same with the focus.
  const input = (id, more = '') => `<input id=${id} ${more}>`;
  const focused = [
    [':focus-within around the host', `.w:focus-within{${paint}}`, '<div id=w class=w>' + tree('h', `:host(:focus-within) .y{${paint}}`, input('x') + '<b id=y class=y>y</b>') + input('v') + '</div>' + input('z'), {x: 'w,y', v: 'w', z: '', '': ''}],
    ['the focus in a slot', '', tree('h', `.s:focus-within{${paint}}:host(:focus-within) .y{${paint}}`, '<div id=s class=s><slot></slot></div>' + input('u') + '<b id=y class=y>y</b>', input('x')) + input('z'), {x: 's,y', u: 'y', z: ''}],
    ['a host that passes the focus on', `#h:focus{${paint}}`, '<div id=h><template shadowrootmode=open shadowrootdelegatesfocus><style>:host(:focus) .y{background:red}</style><input id=x><slot></slot><b id=y class=y>y</b></template><input id=v></div>' + input('z'), {x: 'h,y', z: '', h: 'h,y', v: ''}],
    ['from what is in an element to the element', `.w:focus{${paint}}`, `<div id=w class=w tabindex=0>${input('x')}</div><p id=n></p>`, {x: '', w: 'w', '': ''}],
    ['the same with :focus-within', `.w:focus{${paint}}#n:focus-within{color:blue}`, `<div id=w class=w tabindex=0>${input('x')}</div><p id=n></p>`, {x: '', w: 'w'}],
    [':focus alone', '', tree('h', `input:focus,input:focus + .y{${paint}}`, input('x') + '<b id=y class=y>y</b>' + input('u')) + input('z'), {x: 'x,y', u: 'u', z: ''}],
    ['parts', `#h::part(p):focus{${paint}}`, tree('h', '', input('x', 'part=p') + input('u')) + input('z'), {x: 'x', u: '', z: ''}],
  ];
  for (const [name, css, html, seen] of focused) {
    await show(css, html);
    for (const [id, wanted] of Object.entries(seen)) { await focus(id); await red(`${name}, on ${id || 'nothing'}`, wanted); }
  }
  await show(`.w:focus-within,.w:hover{${paint}}`, '<div id=w class=w>' + tree('h', `:host(:focus-within) .y{${paint}}`, '<p id=p>' + input('x') + '</p><b id=y class=y>y</b>') + '</div>');
  await focus('x');
  await red('before it goes', 'w,y');
  await page.evaluate(() => $('p').remove());
  await red('what has the focus goes', '');
  await page.evaluate(() => { const p = document.createElement('p'); p.innerHTML = '<input id=x>'; $('y').before(p); p.firstChild.focus(); $('h').remove(); });
  await red('its component goes', '');

  // A move in a component costs about what it does on a page without one.
  const time = async inner => {
    await show('.w:hover{color:red}.w:focus-within{color:green}', '<div class=row><span>row</span><b>x</b></div>'.repeat(4000) +
      `<div id=w class=w style="position:fixed;top:0;left:0">${inner}${input('v')}</div>`);
    return page.evaluate(() => {
      const x = $('x'), v = $('v'), y = $('y');
      let best = Infinity;
      for (let k = 0; k < 5; k++) {
        const start = performance.now();
        for (let i = 0; i < 20; i++) { (i % 2 ? x : v).focus({preventScroll: true}); getComputedStyle(y).color; }
        best = Math.min(best, performance.now() - start);
      }
      return best;
    });
  };
  const body = input('x') + '<b id=y class=y>y</b>';
  const plain = await time(body), inside = await time(tree('h', ':host(:focus-within) .y{color:green}', body));
  console.log(`20 moves of the focus: ${inside.toFixed(1)} ms with a component, ${plain.toFixed(1)} ms without`);
  assert.ok(inside < 8 * Math.max(plain, 3), `moves into a component take ${inside} ms, without one ${plain} ms`);
  console.log('ok shadow states');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
