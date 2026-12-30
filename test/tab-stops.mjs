// Tab on pages with a positive tabindex or an open popover looks only at what is
// near, and has to go where the order of the whole page says. KS_HOST names a
// native host, CHROMIUM a browser to compare with; without either the Node host
// runs. --seed 100 --pages 50 tries other pages.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';

const {values: opt} = parseArgs({options: {seed: {type: 'string', default: '1'}, pages: {type: 'string', default: '60'}}});
const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = process.env.CHROMIUM ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');

// Buttons b1, b2 and so on. {name ...} is a popover that o<name> opens.
const cases = [
  ['a positive tabindex', '<b1><b2 tabindex=2><b3 tabindex=1><b4 tabindex=2><b5>', '> > > > > < < < < <', 'b3 b2 b4 b1 b5 b1 b4 b2 b3 -'],
  ['numbers with something around them', '<b1><b2 tabindex=" 2"><b3 tabindex="1x"><b4 tabindex="+1"><b5 tabindex="0002"><b6 tabindex="00">', '> > > > > >', 'b3 b4 b2 b5 b1 b6'],
  ['one number with something after it', '<b1><b2 tabindex="1x">', '> >', 'b2 b1'],
  ['on from what is no stop', '<b1><b2 tabindex=1><b3 tabindex=-1><b4 tabindex=1><b5>', '> > <', 'b4 b1 b4', 'b3.focus()'],
  ['back from what is no stop', '<b1><b2 tabindex=1><b3 tabindex=-1><b4 tabindex=1><b5>', '< > >', 'b2 b4 b1', 'b3.focus()'],
  ['a positive one in a popover', '<b1><oa><b2 tabindex=1>{a <b3><b4 tabindex=3><b5 tabindex=2>}<b6>', '> > > > > > > < < < < < <', 'b2 b1 oa b5 b4 b3 b6 b3 b4 b5 oa b1 b2'],
  ['an opener with a positive tabindex', '<b1><b2 tabindex=1><oa tabindex=1><b3 tabindex=1>{a <b4>}', '> > > > > < < <', 'b2 oa b4 b3 b1 b3 b4 oa'],
  ['a popover in a popover', '<oa><b1>{a <b2><ob><b3>{b <b4 tabindex=1><b5>}<b6>}', '> > > > > > > > < < < <', 'oa b2 ob b4 b5 b3 b6 b1 b6 b3 b5 b4'],
  ['a popover that opens and closes', '<oa><b1>{a <b2 tabindex=1>}', '> > > a.hidePopover() < > a.showPopover({source:b1}) > oa.tabIndex=1 <', 'oa b2 b1 b1 oa b1 b1 b2 b2 b1'],
  ['a tabindex that comes and goes', '<b1><b2><b3>', '> b3.tabIndex=1 > b3.tabIndex=0 > b2.tabIndex=5 < < b2.remove() >', 'b1 b1 b2 b2 b3 b3 b1 b2 - b3'],
  ['a box that scrolls', '<b1 tabindex=1><div id=s style="overflow:auto;height:20px">x<br>y<br>z</div><div id=t style="overflow:auto;height:20px">x<br>y<br><b2 tabindex=2></div><b3>', '> > > >', 'b1 b2 s b3'],
  ['radio buttons', '<input type=radio name=r id=c tabindex=1><b1><input type=radio name=r id=d tabindex=2 checked><b2 tabindex=1>', '> > > < <', 'b2 d b1 d b2'],
];
const written = page => page.replace(/\{(\w+)/g, (_, name) => `<div popover=manual id=${name}`).replace(/(<div popover=manual id=\w+(?: \w+=\w+)*) ?(?=<)/g, '$1>')
  .replaceAll('}', '</div>').replace(/<(b\d|o\w)(?: id=(\w+))?([^>]*)>/g, (_, name, id, rest) => `<button id=${id || name}${rest}>x</button>`);

// A page made of the seed. Of two that differ only in `whole` one has a box with
// a reading flow and nothing in it at its end, for which the order of the whole page is worked out.
function random([seed, whole]) {
  let s = seed * 7919 + 13, id = 0, popovers = 0;
  const R = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; };
  const pick = a => a[R(a.length)];
  const attrs = () => ` id=e${++id}${R(3) ? '' : ` tabindex="${pick(['1', '2', '3', '1x', '0', '-1', 'x'])}"`}${R(9) ? '' : pick([' hidden', ' inert', ' disabled', ' style="visibility:hidden"'])}`;
  const kids = d => Array.from({length: 1 + R(4)}, () => make(d + 1)).join('');
  const make = d => {
    const k = R(d > 3 ? 5 : 11);
    if (k < 2) return `<button${attrs()}>x</button>`;
    if (k === 2) return pick([`<a href="#"${attrs()}>x</a>`, `<input${attrs()}>`, `<p${attrs()}>x</p>`, `<input type=radio name=r${R(2)}${attrs()}>`]);
    if (k < 5) return `<button popovertarget=p${1 + R(4)}${attrs()}>x</button>`;
    if (k < 8) return `<div${attrs()}>${kids(d)}</div>`;
    if (k === 8) return pick([`<details open${attrs()}><summary>x</summary>${kids(d)}</details>`, `<dialog open${attrs()}>${kids(d)}</dialog>`, `<fieldset${attrs()}>${kids(d)}</fieldset>`,
      `<div${attrs()}><div style="overflow:auto;height:20px"${attrs()}>${kids(d)}<br><br><br></div></div>`]);
    if (popovers > 3) return '';
    const p = ++popovers;
    return `<div popover=${pick(['manual', 'auto', 'hint'])} id=p${p}${R(3) ? '' : ` tabindex=${R(3)}`}>${kids(d)}</div>`;
  };
  document.body.innerHTML = Array.from({length: 5 + R(5)}, () => make(0)).join('') + `<div${whole ? ' style="display:flex;reading-flow:flex-visual"' : ''}></div>`;
  for (let p = popovers; p > 0; p--) {
    const by = document.querySelectorAll(`[popovertarget=p${p}]`);
    if (R(4)) try { document.getElementById('p' + p).showPopover(by.length ? {source: by[R(by.length)]} : {}); } catch {}
  }
  const all = document.body.querySelectorAll('[id]');
  if (R(2)) all[R(all.length)].focus();
  window.change = () => {
    const n = pick([...document.body.querySelectorAll('[id]')]), k = R(5);
    if (!n) return;
    if (k === 0) n.remove(); else if (k === 1) n.tabIndex = R(4); else if (k === 2) n.focus(); else if (k === 3) n.toggleAttribute('inert');
    else { const p = document.querySelector('[popover]'); if (p) try { p.togglePopover({source: n}); } catch {} }
  };
}
const focused = () => { const n = document.activeElement; return n && n !== document.body ? n.id || n.localName : '-'; };

let compared = 0;
const wrong = [];
const check = async browser => {
  const page = await browser.newPage({viewport: {width: 800, height: 600}});
  for (const [name, html, keys, want, before] of cases) {
    await page.goto('about:blank');
    await page.setContent('<!doctype html><body>' + written(html));
    await page.evaluate(before => {
      for (const p of document.querySelectorAll('[popover]')) p.showPopover({source: document.getElementById('o' + p.id)});
      if (before) (0, eval)(before);
    }, before);
    const seen = [];
    for (const key of keys.split(' ')) {
      if (key === '>' || key === '<') await page.keyboard.press(key === '>' ? 'Tab' : 'Shift+Tab'); else await page.evaluate(key);
      seen.push(await page.evaluate(focused));
    }
    if (seen.join(' ') !== want) wrong.push(`${name}: ${seen.join(' ')}, not ${want}`);
  }

  assert.deepEqual(wrong, []);

  if (host) for (let seed = +opt.seed; seed < +opt.seed + +opt.pages; seed++) {
    const runs = [];
    for (const whole of [false, true]) {
      // Tab goes on from where it was in the last document otherwise.
      await page.goto('about:blank');
      await page.setContent('<!doctype html><body>');
      await page.evaluate(random, [seed, whole]);
      const seen = [await page.evaluate(focused)];
      for (let i = 0; i < 12; i++) {
        if (i % 5 === 4) await page.evaluate(() => change());
        await page.keyboard.press((seed + (i >> 2)) % 3 ? 'Tab' : 'Shift+Tab');
        seen.push(await page.evaluate(focused));
      }
      runs.push(seen.join(' '));
    }
    assert.equal(runs[0], runs[1], `page ${seed}`);
    compared++;
  }

  // One more element that comes first must not make every Tab look at the page.
  const time = async first => {
    await page.setContent('<!doctype html><body>' + first + Array.from({length: 2000}, (_, i) => `<div><a href="#">${i}</a> <button>x</button></div>`).join(''));
    await page.evaluate(() => { for (const p of document.querySelectorAll('[popover]')) p.showPopover({source: p.previousSibling}); });
    const took = [];
    for (let i = 0; i < 12; i++) { const from = performance.now(); await page.keyboard.press('Tab'); took.push(performance.now() - from); }
    return took.sort((a, b) => a - b)[6];
  };
  const plain = await time('<button>x</button>');
  for (const first of ['<button tabindex=1>x</button>', '<button>x</button><div popover=manual><button>x</button></div>', '<button>x</button><div popover=manual><button tabindex=1>x</button></div>']) {
    const took = await time(first);
    assert(took < plain * 4 + 4, `Tab takes ${took.toFixed(1)} ms after ${first}, and ${plain.toFixed(1)} without it`);
  }
  await page.close();
};
try {
  if (process.env.CHROMIUM) {
    const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
    try { await check(browser); } finally { await browser.close(); }
  } else {
    const [line] = await once(host.stdout, 'data');
    const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
    await check(browser);
    await browser.close();
  }
} finally {
  if (host) { host.kill('SIGTERM'); await exited; }
}
console.log(`tab stops: ok, ${cases.length} pages and ${compared} random ones`);
