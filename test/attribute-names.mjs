// Attributes are written natively unless their name has a meaning for the
// prelude on that element (attr_follow in src/ks_web.goose). What follows from
// such a name must still follow, both ways must agree on the others, and the
// others must be quick. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

// What follows, with the answers of Chromium.
const effects = async () => {
  const out = {}, turn = () => new Promise(done => setTimeout(done, 30));
  const make = html => { const box = document.createElement('div'); box.innerHTML = html; document.body.replaceChildren(box); return box.firstElementChild; };
  const all = (root, q) => [...root.querySelectorAll(q)];
  const set = (e, name, value = '') => e.setAttribute(name, value);
  const check = async (name, run) => { try { out[name] = await run(); } catch (e) { out[name] = String(e); } };
  const told = async (e, type, act) => { let n = 0; e.addEventListener(type, () => n++); act(); await turn(); return n; };

  await check('input checked', () => { const e = make('<input type="checkbox">'); set(e, 'checked'); const was = e.checked; e.removeAttribute('checked'); return [was, e.checked]; });
  await check('input type', () => { const e = make('<input value="a">'); e.value = 'b'; set(e, 'type', 'checkbox'); return [e.value, e.getAttribute('value'), e.matches(':checked')]; });
  await check('input required', () => { const e = make('<input>'); set(e, 'required'); const was = e.matches(':invalid'); set(e, 'value', 'a'); return [was, e.matches(':invalid')]; });
  await check('input pattern', () => { const e = make('<input value="a">'); set(e, 'pattern', 'b'); const was = e.matches(':invalid'); set(e, 'value', 'b'); return [was, e.matches(':invalid')]; });
  await check('input value and type', () => { const e = make('<input>'); set(e, 'value', 'a'); set(e, 'type', 'email'); const was = e.matches(':invalid'); set(e, 'value', 'a@b'); return [was, e.matches(':invalid')]; });
  await check('input max', () => { const e = make('<input type="number" value="5">'); set(e, 'max', 3); const was = e.matches(':out-of-range') && e.matches(':invalid'); set(e, 'max', 7); return [was, e.matches(':invalid')]; });
  await check('input disabled', () => { const e = make('<input required>'); set(e, 'disabled'); const was = [e.matches(':invalid'), e.willValidate]; e.removeAttribute('disabled'); return [...was, e.matches(':invalid')]; });
  await check('input customised', () => { const e = make('<input>'); e.setCustomValidity('no'); set(e, 'value', 'a'); return e.matches(':invalid'); });
  await check('input multiple', () => { const e = make('<input type="email" value="a@b,c@d">'); const was = e.matches(':invalid'); set(e, 'multiple'); return [was, e.matches(':invalid')]; });
  await check('radio name', () => { const [a, b] = all(make('<form><input type="radio" name="a" checked><input type="radio" name="b" checked></form>'), 'input'); set(b, 'name', 'a'); return [a.checked, b.checked]; });
  await check('textarea required', () => { const e = make('<textarea></textarea>'); set(e, 'required'); return e.matches(':invalid'); });
  await check('select multiple', () => { const e = make('<select><option>a<option selected>b</select>'); set(e, 'multiple'); e.options[0].selected = true; const was = e.selectedOptions.length; e.removeAttribute('multiple'); return [was, e.selectedOptions.length, e.value]; });
  await check('select size', () => { const e = make('<select><option>a<option>b</select>'); set(e, 'size', 3); return e.selectedIndex; });
  await check('select required', () => { const e = make('<select><option value="">a<option>b</select>'); set(e, 'required'); return e.matches(':invalid'); });
  await check('option selected', () => { const e = make('<select><option>a<option>b</select>'); set(e.options[1], 'selected'); return e.value; });
  await check('option disabled', () => { const e = make('<select><option>a<option>b</select>'); set(e.options[0], 'disabled'); return [e.value, e.selectedIndex]; });
  await check('optgroup disabled', () => { const e = make('<select><optgroup><option>a</optgroup><option>b</select>'); set(e.firstElementChild, 'disabled'); return e.selectedIndex; });
  await check('details open', () => { const e = make('<details><summary>a</summary>b</details>'); return told(e, 'toggle', () => set(e, 'open')); });
  await check('details name', () => { const [a, b] = all(make('<div><details name="a" open></details><details open></details></div>'), 'details'); set(b, 'name', 'a'); return [a.open, b.open]; });
  await check('popover', () => { const e = make('<p popover="auto">a</p>'); e.showPopover(); const was = e.matches(':popover-open'); set(e, 'popover', 'manual'); return [was, e.matches(':popover-open')]; });
  await check('popovertarget', () => { const e = make('<button>a</button>'); const p = document.body.appendChild(document.createElement('p')); p.popover = 'auto'; e.popoverTargetElement = p; const was = e.popoverTargetElement === p; set(e, 'popovertarget', 'none'); return [was, e.popoverTargetElement]; });
  await check('aria reference', () => { const e = make('<p></p>'); e.ariaLabelledByElements = [document.body]; const was = e.ariaLabelledByElements.length; set(e, 'aria-labelledby', 'none'); return [was, e.ariaLabelledByElements.length]; });
  await check('inline handler', () => { const e = make('<p></p>'); globalThis.heard = 0; set(e, 'onclick', 'heard++'); e.click(); set(e, 'onclick', 'heard += 5'); e.click(); e.removeAttribute('onclick'); e.click(); return heard; });
  await check('slot', () => { const e = make('<div><p>a</p></div>'); const r = e.attachShadow({mode: 'open'}); r.innerHTML = '<slot name="a"></slot><slot name="b"></slot>'; const [a, b] = r.children, p = e.firstElementChild; set(p, 'slot', 'a'); const was = p.assignedSlot === a; set(p, 'slot', 'b'); return [was, p.assignedSlot === b]; });
  await check('slot name', () => { const e = make('<div><p slot="a">a</p></div>'); const s = e.attachShadow({mode: 'open'}).appendChild(document.createElement('slot')); const was = s.assignedNodes().length; set(s, 'name', 'a'); return [was, s.assignedNodes().length]; });
  await check('canvas width', () => { const e = make('<canvas width="4" height="4"></canvas>'), c = e.getContext('2d'); c.fillRect(0, 0, 4, 4); const was = c.getImageData(0, 0, 1, 1).data[3]; set(e, 'width', '4'); return [was, c.getImageData(0, 0, 1, 1).data[3]]; });
  await check('img src', () => { const e = make('<img>'); return told(e, 'error', () => set(e, 'src', 'data:,')); });
  await check('image href', () => { const e = make('<svg><image></image></svg>').firstElementChild; return told(e, 'error', () => set(e, 'href', 'data:,')); });
  await check('iframe srcdoc', async () => { const e = make('<iframe></iframe>'); await told(e, 'load', () => set(e, 'srcdoc', '<b>a</b>')); return e.contentDocument.body.innerHTML; });
  await check('script src', async () => { const e = document.createElement('script'); document.body.append(e); globalThis.ran = 0; set(e, 'src', 'data:text/javascript,ran=1'); await turn(); return ran; });
  await check('script async', () => { const e = document.createElement('script'), was = e.async; set(e, 'async'); e.removeAttribute('async'); return [was, e.async]; });
  await check('link disabled', async () => { const e = make('<link rel="stylesheet" href="data:text/css,p{color:rgb(1,2,3)}">'); const p = document.body.appendChild(document.createElement('p')); await turn(); const was = getComputedStyle(p).color; set(e, 'disabled'); await turn(); return [was, getComputedStyle(p).color]; });
  await check('link href', async () => { const e = make('<link rel="stylesheet">'); const p = document.body.appendChild(document.createElement('p')); set(e, 'href', 'data:text/css,p{color:rgb(1,2,3)}'); await turn(); return getComputedStyle(p).color; });
  await check('style', () => { const e = make('<p>a</p>'); set(e, 'style', 'color: rgb(1, 2, 3)'); const was = [e.style.color, getComputedStyle(e).color]; set(e, 'style', 'color: rgb(3, 2, 1)'); return [...was, e.style.color, getComputedStyle(e).color]; });
  await check('hidden, dir and lang', () => { const e = make('<p>a</p>'); set(e, 'hidden'); set(e, 'dir', 'rtl'); set(e, 'lang', 'fr'); return [getComputedStyle(e).display, e.matches(':dir(rtl)'), e.matches(':lang(fr)')]; });
  await check('text of values', () => { const e = make('<p></p>'); [1, -0, 1.5, 1e21, NaN, true, false, null, undefined].forEach((v, i) => { e.setAttribute('v' + i, v); e.setAttributeNS(null, 'W' + i, v); }); return [...e.attributes].map(a => a.name + a.value).join(); });
  await check('missing values', () => { const e = make('<p></p>'), fails = f => { try { f(); } catch (x) { return x.name; } }; return [fails(() => e.setAttribute('a')), fails(() => e.setAttributeNS(null, 'a')), fails(() => e.removeAttribute()), fails(() => e.setAttribute('a b', 1)), fails(() => e.setAttributeNS(null, 'a:b', 1)), fails(() => e.setAttributeNS(null, 'xmlns', 1))]; });
  await check('custom element', () => { const log = []; customElements.define('x-names', class extends HTMLElement { static formAssociated = true; static observedAttributes = ['foo']; attributeChangedCallback(...a) { log.push(a.join()); } formDisabledCallback(d) { log.push(d); } formAssociatedCallback(f) { log.push(f && f.id); } }); const f = make('<form id="f"></form>'), e = document.body.appendChild(document.createElement('x-names')); set(e, 'foo', 1); set(e, 'bar', 1); e.removeAttribute('foo'); set(e, 'disabled'); set(e, 'form', 'f'); set(f, 'id', 'g'); return log; });
  document.body.replaceChildren();
  return out;
};

const expected = {
  'input checked': [true, false],
  'input type': ['b', 'b', false],
  'input required': [true, false],
  'input pattern': [true, false],
  'input value and type': [true, false],
  'input max': [true, false],
  'input disabled': [false, false, true],
  'input customised': true,
  'input multiple': [true, false],
  'radio name': [false, true],
  'textarea required': true,
  'select multiple': [2, 1, 'a'],
  'select size': 0,
  'select required': true,
  'option selected': 'b',
  'option disabled': ['a', 0],
  'optgroup disabled': 0,
  'details open': 1,
  'details name': [true, false],
  'popover': [true, false],
  'popovertarget': [true, null],
  'aria reference': [1, 0],
  'inline handler': 6,
  'slot': [true, true],
  'slot name': [0, 1],
  'canvas width': [255, 0],
  'img src': 1,
  'image href': 1,
  'iframe srcdoc': '<b>a</b>',
  'script src': 1,
  'script async': [true, false],
  'link disabled': ['rgb(1, 2, 3)', 'rgb(0, 0, 0)'],
  'link href': 'rgb(1, 2, 3)',
  'style': ['rgb(1, 2, 3)', 'rgb(1, 2, 3)', 'rgb(3, 2, 1)', 'rgb(3, 2, 1)'],
  'hidden, dir and lang': ['none', true, true],
  'text of values': 'v01,W01,v10,W10,v21.5,W21.5,v31e+21,W31e+21,v4NaN,W4NaN,v5true,W5true,v6false,W6false,v7null,W7null,v8undefined,W8undefined',
  'missing values': ['TypeError', 'TypeError', 'TypeError', 'InvalidCharacterError', 'NamespaceError', 'NamespaceError'],
  'custom element': ['foo,,1,', 'foo,1,,', true, 'f', null],
};

// The same random writes on two elements, of which one has an observer: with
// one every write goes the long way.
const twins = () => {
  const bad = [];
  let seed = 5;
  const any = n => (seed = seed * 16807 % 2147483647) % n, pick = l => l[any(l.length)];
  const names = 'foo FOO href target tabindex hidden lang dir style title type value name for alt placeholder readonly disabled checked required pattern min max maxlength multiple size selected open slot width height d fill cx xlink:href key is'.split(' ');
  const values = ['', '1', 'a', 'text', 'checkbox', 'number', 'email', 'color: red', 'rtl', 5, 1.5, true, null, undefined];
  const read = e => [[...e.attributes].map(a => a.name + '=' + a.value).join(), e.value, e.checked, e.type, e.open, e.selectedIndex, e.tabIndex, ...[':valid', ':invalid', ':checked', ':disabled', ':in-range', ':read-only', ':dir(rtl)'].map(q => e.matches(q))].join('|');
  for (const tag of 'p a label td li button input textarea select option optgroup fieldset details dialog output progress meter form img svg:circle svg:path svg:use svg:svg'.split(' ')) for (let round = 0; round < 6; round++) {
    const pair = [0, 1].map(i => document.body.appendChild(document.createElement('div')).appendChild(tag.startsWith('svg:') ? document.createElementNS('http://www.w3.org/2000/svg', tag.slice(4)) : document.createElement(tag)));
    const heard = new MutationObserver(() => {});
    heard.observe(pair[1], {attributes: true});
    for (let i = 0; i < 30; i++) {
      const name = pick(names), value = pick(values), way = any(7);
      const [a, b] = pair.map(e => {
        try {
          if (way < 4) e.setAttribute(name, value);
          else if (way === 4) e.setAttributeNS(null, name, value);
          else if (way === 5) e.removeAttribute(name);
          else e.toggleAttribute(name);
        } catch (x) { return x.name; }
        return read(e);
      });
      if (a !== b) { bad.push(`${tag} ${way} ${name}=${value}: ${a} and not ${b}`); break; }
    }
    heard.disconnect();
    document.body.replaceChildren();
  }
  return bad;
};

const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(effects), expected);
  assert.deepEqual(await page.evaluate(twins), []);

  // Growth. The long way takes over twenty times as long as the short one.
  const times = await page.evaluate(() => {
    const time = f => Math.min(...Array.from({length: 7}, () => { const s = performance.now(); for (let i = 0; i < 3000; i++) f(i); return performance.now() - s; }));
    const make = (tag, svg) => svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    const p = make('p'), out = {base: time(() => p.setAttribute('class', 'a'))};
    for (const [tag, name, svg] of [['p', 'foo'], ['a', 'href'], ['label', 'for'], ['input', 'value'], ['input', 'name'], ['circle', 'cx', 1], ['path', 'd', 1]]) {
      const e = make(tag, svg);
      out[tag + ' ' + name] = time(i => e.setAttribute(name, i & 1 ? 'a' : 'b'));
    }
    const c = make('circle', 1);
    out.number = time(i => c.setAttribute('cx', i));
    out.setAttributeNS = time(() => c.setAttributeNS(null, 'cx', '1'));
    out.removed = time(() => { p.setAttribute('foo', 'a'); p.removeAttribute('foo'); }) / 2;
    return out;
  });
  console.log(times);
  for (const [what, took] of Object.entries(times)) assert(took < Math.max(times.base, 0.5) * 8, `${what}: ${took} ms, next to ${times.base} ms`);

  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
