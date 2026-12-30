// Tab on pages with focus groups looks only at what is near, and has to go where
// the order of the whole page says. KS_HOST names a native host; without it the
// Node host runs. --seed 100 --pages 50 tries other pages.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';

const {values: opt} = parseArgs({options: {seed: {type: 'string', default: '1'}, pages: {type: 'string', default: '60'}}});
const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// Buttons b1, b2 and so on, and where a row of keys goes.
const cases = [
  ['a group is one stop', '<b1><div focusgroup=toolbar><b2><b3></div><b4>', '> > > > < < < <', 'b1 b2 b4 - b4 b2 b1 -'],
  ['what had the focus last', '<b1><div focusgroup=toolbar><b2><b3></div><b4>', '> > r > < <', 'b1 b2 b3 b4 b3 b1'],
  ['no memory', '<b1><div focusgroup="toolbar nomemory"><b2><b3></div><b4>', '> > r > <', 'b1 b2 b3 b4 b2'],
  ['a start', '<b1><div focusgroup=toolbar><b2><b3 focusgroupstart></div><b4>', '> > > <', 'b1 b3 b4 b3'],
  ['what is out of the group parts it', '<div focusgroup=toolbar><b1><b2><span focusgroup=none><b3></span><b4><b5></div><b6>', '> > > > < < <', 'b1 b3 b4 b6 b4 b3 b1'],
  ['a group in a group', '<div focusgroup=toolbar><b1><div focusgroup=menu><b2><b3></div><b4></div><b5>', '> > > >', 'b1 b2 b4 b5'],
  ['a field in a group', '<b1><div focusgroup=toolbar><b2><input id=b3><b4></div><b5>', '> > > > <', 'b1 b2 b5 - b5'],
  ['out of a field that keeps the arrows', '<b1><div focusgroup=toolbar><b2><input id=b3><b4></div><b5>', '> > < <', 'b4 b5 b4 b1', 'b3.focus()'],
  ['on from what is no stop', '<b1><div focusgroup=toolbar><b2><b3 tabindex=-1><b4></div><b5>', '> <', 'b5 b2', 'b3.focus()'],
  ['a positive tabindex as well', '<b1><div focusgroup=toolbar><b2><b3></div><b4 tabindex=1>', '> > > >', 'b4 b1 b2 -'],
];
const written = page => page.replace(/<(b\d)([^>]*)>/g, '<button id=$1$2>x</button>');

// A page made of the seed. Of two that differ only in `whole` one has a box with
// a reading flow and nothing in it at its end, for which the order of the whole page is worked out.
function random([seed, whole]) {
  let s = seed * 7919 + 13, id = 0;
  const R = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; };
  const pick = a => a[R(a.length)];
  const attrs = () => ` id=e${++id}${R(4) ? '' : ` tabindex="${pick(seed % 5 ? ['0', '-1', '-1', 'x'] : ['0', '-1', '1', '2'])}"`}${R(9) ? '' : pick([' hidden', ' inert', ' disabled', ' style="visibility:hidden"'])}${R(9) ? '' : ' focusgroupstart'}`;
  const kids = d => Array.from({length: 1 + R(4)}, () => make(d + 1)).join('');
  const kinds = ['toolbar', 'menu', 'tablist nomemory', 'radiogroup', 'listbox block', 'menubar wrap', 'toolbar block nowrap', 'none', 'inline'];
  const make = d => {
    const k = R(d > 3 ? 4 : 11);
    if (k < 2) return `<button${attrs()}>x</button>`;
    if (k < 4) return pick([`<a href="#"${attrs()}>x</a>`, `<input${attrs()}>`, `<p${attrs()}>x</p>`, `<input type=radio name=r${R(2)}${R(4) ? '' : ' checked'}${attrs()}>`, `<select${attrs()}><option>x</select>`]);
    if (k < 6) return `<div${attrs()}>${kids(d)}</div>`;
    if (k < 9) return `<div focusgroup="${pick(kinds)}"${attrs()}>${kids(d)}</div>`;
    if (k === 9) return `<div style="overflow:auto;height:20px"${attrs()}>${kids(d)}<br><br><br></div>`;
    return R(3) ? `<fieldset${attrs()}>${kids(d)}</fieldset>` : `<div${attrs()}><template shadowrootmode=open><button>x</button><slot></slot></template>${kids(d)}</div>`;
  };
  document.body.setHTMLUnsafe(Array.from({length: 5 + R(5)}, () => make(0)).join('') + `<div${whole ? ' style="display:flex;reading-flow:flex-visual"' : ''}></div>`);
  const all = document.body.querySelectorAll('[id]');
  if (R(2)) all[R(all.length)].focus();
  window.change = () => {
    const n = pick([...document.body.querySelectorAll('[id]')]), k = R(5);
    if (!n) return;
    if (k === 0) n.remove(); else if (k === 1) n.tabIndex = R(2) - 1; else if (k === 2) n.focus(); else if (k === 3) n.toggleAttribute('inert');
    else n.setAttribute('focusgroup', pick(kinds));
  };
}
const focused = () => { const n = document.activeElement; return n && n !== document.body ? n.id || n.localName : '-'; };
const KEYS = {'>': 'Tab', '<': 'Shift+Tab', r: 'ArrowRight'};

let compared = 0;
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage({viewport: {width: 800, height: 600}});
  const wrong = [];
  for (const [name, html, keys, want, before] of cases) {
    await page.goto('about:blank');
    await page.setContent('<!doctype html><body>' + written(html));
    if (before) await page.evaluate(before);
    const seen = [];
    for (const key of keys.split(' ')) { await page.keyboard.press(KEYS[key]); seen.push(await page.evaluate(focused)); }
    if (seen.join(' ') !== want) wrong.push(`${name}: ${seen.join(' ')}, not ${want}`);
  }
  for (let seed = +opt.seed; seed < +opt.seed + +opt.pages; seed++) {
    const runs = [];
    for (const whole of [false, true]) {
      // Tab goes on from where it was in the last document otherwise.
      await page.goto('about:blank');
      await page.setContent('<!doctype html><body>');
      await page.evaluate(random, [seed, whole]);
      const seen = [await page.evaluate(focused)];
      for (let i = 0; i < 14; i++) {
        if (i % 5 === 4) await page.evaluate(() => change());
        await page.keyboard.press(i % 4 === 2 ? 'ArrowRight' : (seed + (i >> 2)) % 3 ? 'Tab' : 'Shift+Tab');
        seen.push(await page.evaluate(focused));
      }
      runs.push(seen.join(' '));
    }
    if (runs[0] !== runs[1]) wrong.push(`page ${seed}:\n  ${runs[0]}\n  ${runs[1]}`);
    compared++;
  }
  assert.deepEqual(wrong, []);

  // A group must not make every Tab look at the page.
  const time = async first => {
    await page.setContent('<!doctype html><body>' + first + Array.from({length: 2000}, (_, i) => `<div><a href="#">${i}</a> <button>x</button></div>`).join(''));
    const took = [];
    for (let i = 0; i < 12; i++) { const from = performance.now(); await page.keyboard.press('Tab'); took.push(performance.now() - from); }
    return took.sort((a, b) => a - b)[6];
  };
  const plain = await time('<button>x</button>'), took = await time('<div focusgroup=toolbar><button>x</button><button>x</button></div>');
  assert(took < plain * 4 + 4, `Tab takes ${took.toFixed(1)} ms with a group, and ${plain.toFixed(1)} without`);
  await browser.close();
} finally {
  host.kill('SIGTERM'); await exited;
}
console.log(`tab groups: ok, ${cases.length} pages and ${compared} random ones`);
