// A change below the subject of a :has() rule restyles something only if :has()
// now gives another answer. What it said before must never be out of date.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();

  // The sheet is read in the first pass over the styles.
  await page.setContent('<!doctype html><style>form:has(.on) b { color: rgb(1, 0, 0) }</style><form><b>x</b><i></i><i></i></form>');
  assert.deepEqual(await page.evaluate(() => {
    const [one, two] = document.querySelectorAll('i'), rows = [];
    for (const e of [one, two, one, two]) { e.classList.toggle('on'); rows.push(getComputedStyle(document.querySelector('b')).color.match(/\d+/)[0]); }
    return rows.join('');
  }), '1110');

  // Changes at random: what the styles say against what matches() says.
  const random = ([rules, names]) => {
    let seed = 11;
    const any = n => (seed = seed * 16807 % 2147483647) % n, pick = list => list[any(list.length)];
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = `* { ${rules.map((_, i) => `--r${i}: no;`).join(' ')} }\n` + rules.map((r, i) => `${r} { --r${i}: yes }`).join('\n');
    const main = document.body.appendChild(document.createElement('main')), out = [];
    const words = () => names.filter(() => any(3) === 0).join(' ');
    const make = depth => {
      const e = document.createElement(pick(['div', 'p', 'b']));
      e.className = words();
      if (any(6) === 0) e.hidden = true;
      for (let i = depth && any(4); i > 0; i--) e.append(make(depth - 1));
      return e;
    };
    for (let i = 0; i < 6; i++) main.append(make(3));
    for (let step = 0; step < 150; step++) {
      const all = [...main.querySelectorAll('*')], e = pick(all), to = pick(all), what = any(8);
      if (what < 3) e.classList.toggle(pick(names));
      else if (what === 3) e.hidden = !e.hidden;
      else if (what === 4) e.before(make(1));
      else if (what === 5) e.append(make(2));
      else if (what === 6 && all.length > 40) e.remove();
      else if (!e.contains(to)) to.before(e);
      for (const x of main.querySelectorAll('*')) {
        const style = getComputedStyle(x);
        rules.forEach((r, i) => {
          const got = style.getPropertyValue(`--r${i}`).trim() === 'yes';
          if (got !== x.matches(r) && out.length < 5) out.push(`step ${step}: ${r} on ${x.localName}.${x.className}: ${got}`);
        });
      }
    }
    main.remove(); style.remove();
    return out;
  };
  const near = [
    '.x:has(.a)', '.x:has(.a) .y', '.x:has(> .a) > .y', '.x:has(.a.b) *', '.x:has(.a:not(.b)) .y', '.x:has(.a > .b) .y', '.x:has(.a + .b) .y',
    '.x:has(.a ~ .b) + *', '.x:has([hidden]) ~ .y', '.x:not(:has(.a)) .y', '.x:is(.b, :has(.a)) > *', 'div:has(p) b',
    '.x:has(.a):has(.b) .y', '.x:has(.a, .b) .y', '.y .x:has(.a) *', '.x:has(.a) .y:has(.b) *',
  ];
  // Those further out have more to look at: a place among siblings, emptiness,
  // what is beside or around the subject, any element at all.
  for (const more of [[], ['.x:has(.a:first-child) .y', '.x:has(.a:empty) .y'], ['.x:has(+ .a) .y', '.x:has(~ .b) *'], ['.x:has(:is(.a .b)) .y'], [':has(> .a)', '.x:has(:not(.a)) .y']]) {
    const fresh = await browser.newPage();
    await fresh.setContent('<!doctype html><body>');
    assert.deepEqual(await fresh.evaluate(random, [[...near, ...more], ['x', 'y', 'a', 'b']]), []);
    await fresh.close();
  }

  // Rules that a script adds, changes and removes, before, after and between
  // changes of the answer, against a pass over the whole page.
  const sheets = await browser.newPage();
  await sheets.setContent('<!doctype html><body>');
  assert.deepEqual(await sheets.evaluate(() => {
    const CHANGES = {
      'rule added': (s, rule) => { s.insertRule(rule(2), s.cssRules.length); },
      'rule added in front': (s, rule) => { s.insertRule(rule(2), 0); },
      'rule removed': s => s.deleteRule(1),
      'both rules removed': s => { s.deleteRule(1); s.deleteRule(0); },
      'selector changed': s => { s.cssRules[1].selectorText = '.none'; },
      'selector changed back': (s, rule) => { s.cssRules[0].selectorText = '.none'; s.cssRules[0].selectorText = rule(0).split('{')[0]; },
      'value changed': s => { s.cssRules[1].style.zIndex = 9; },
      'sheet disabled': s => { s.disabled = true; },
      'sheet for print': s => { s.media.mediaText = 'print'; },
      'sheet removed': s => s.ownerNode.remove(),
      'sheet added': (s, rule, root) => { const e = document.createElement('style'); e.textContent = rule(3); (root.head || root).append(e); },
      'text changed': (s, rule) => { s.ownerNode.textContent = rule(4); },
      'sheet adopted': (s, rule, root) => { const one = new CSSStyleSheet(); one.replaceSync(rule(5)); root.adoptedStyleSheets = [one]; },
    };
    const wrong = [];
    let count = 0;
    for (const [select, inside] of [['.x:has(.on) b', false], ['.x:has(.on) b', true], ['.x:has(+ .on) b', false], [':has(> .on) > b', false], ['.x:has(.on)::before', false], ['.x:has(.on)::before', true]]) {
      for (const [what, change] of Object.entries(CHANGES)) for (const order of ['CF', 'FC', 'F CF', 'FC F']) for (const was of ['', 'on']) {
        document.adoptedStyleSheets = [];
        document.head.replaceChildren();
        document.body.innerHTML = '<div></div>';
        const root = inside ? document.body.firstChild.attachShadow({mode: 'open'}) : document.body.firstChild;
        const rule = i => `${select} { z-index: ${i}; ${['order: 1', 'orphans: 7', 'order: 3', 'order: 4', 'orphans: 5', 'order: 6'][i]} }`;
        root.innerHTML = `<style>${rule(0)}${rule(1)}</style><section class="x"><b>b</b><i class="${was}"></i></section><i class="${was}"></i>`;
        const read = () => [...root.querySelectorAll('.x, b')].map(e => ['', '::before'].map(part => {
          const s = getComputedStyle(e, part);
          return s.zIndex + s.order + s.orphans;
        })).join();
        const sheet = root.querySelector('style').sheet;
        read();
        for (const step of order) {
          if (step === 'C') change(sheet, rule, inside ? root : document);
          else if (step === 'F') for (const i of root.querySelectorAll('i')) i.classList.toggle('on');
          else read();
        }
        const got = read();
        document.documentElement.setAttribute('data-x', count++);
        const should = read();
        if (got !== should && wrong.length < 5) wrong.push(`${select}${inside ? ' in a shadow tree' : ''}, ${what}, ${order} from "${was}": ${got}, should be ${should}`);
      }
    }
    return wrong;
  }), []);
  // The changed sheet asks the same :has() again, among other new rules.
  await sheets.setContent('<!doctype html><style>div:has(.a) { color: rgb(1, 0, 0) }</style><div>x<i class="a"></i></div>');
  assert.equal(await sheets.evaluate(() => {
    const color = () => getComputedStyle(document.querySelector('div')).color;
    const before = color();
    document.querySelector('i').remove();
    document.querySelector('style').textContent = 'u { top: 0 } div:has(.a) { color: rgb(1, 0, 0) } u { top: 1px }';
    return before + ' ' + color();
  }), 'rgb(1, 0, 0) rgb(0, 0, 0)');
  // Those of a media query that starts and stops to hold.
  await sheets.setContent('<!doctype html><style>@media (min-width: 700px) { .x:has(.on) b { z-index: 1 } }</style><div class="x"><b></b><i></i></div>');
  const wide = [];
  for (const width of [600, 800, 800, 600, 800]) {
    wide.push(await sheets.evaluate(() => getComputedStyle(document.querySelector('b')).zIndex));
    await sheets.setViewportSize({width, height: 400});
    await sheets.evaluate(() => document.querySelector('i').classList.toggle('on'));
    wide.push(await sheets.evaluate(() => getComputedStyle(document.querySelector('b')).zIndex));
  }
  assert.equal(wide.join(' '), 'auto auto auto auto auto 1 1 auto auto 1');
  // A pseudo-element that isn't there has its style worked out when asked for,
  // and two elements can share it.
  await sheets.setContent('<!doctype html><style>.x:has(.on)::before { z-index: 5 } .x:has(.on)::after { z-index: 6 }</style><p class="x"><i></i></p><p class="x"><i></i></p>');
  assert.equal(await sheets.evaluate(() => {
    const out = [], [one, two] = document.querySelectorAll('i');
    const read = () => out.push([...document.querySelectorAll('.x')].map(e => getComputedStyle(e, '::before').zIndex + getComputedStyle(e, '::after').zIndex).join('/'));
    read();
    for (const i of [two, one, two]) { i.className = i.className ? '' : 'on'; read(); }
    return out.join(' ');
  }), 'autoauto/autoauto autoauto/56 56/56 56/autoauto');
  // Much of the page inherits from the subject, or nothing does.
  await sheets.setContent('<!doctype html><style>form:has(.on) { color: rgb(1, 0, 0); margin: 3px } p { margin: 0 }</style><form></form>');
  assert.equal(await sheets.evaluate(() => {
    const form = document.querySelector('form'), out = [];
    form.innerHTML = '<p>a <b>b</b></p>'.repeat(1500);
    const read = () => out.push(['p', 'p:last-child b'].map(s => getComputedStyle(document.querySelector(s)).color.match(/\d+/)[0]).join('') + getComputedStyle(form).marginTop);
    read();
    for (let i = 0; i < 4; i++) { form.children[i % 2 * 700].classList.toggle('on'); read(); }
    return out.join(' ');
  }), '000px 113px 113px 113px 000px');
  await sheets.close();

  // Layout, not the pass over the styles, asks for the marks of these.
  await page.setContent(`<!doctype html><style>li:has(.on)::marker { color: red; content: "on " } p:has(.on)::first-letter { font-size: 40px }
    q { display: list-item; margin-left: 40px } q:has(.on)::before { content: "a"; display: list-item } q:has(.on)::before::marker { content: "m " }</style>
    <ul><li>one <i></i></li></ul><p>two <i></i></p><q>three <i></i></q>`);
  const off = await page.screenshot();
  const turn = () => page.evaluate(() => { for (const i of document.querySelectorAll('i')) i.classList.toggle('on'); });
  await turn();
  const on = await page.screenshot();
  await page.evaluate(() => document.documentElement.setAttribute('data-x', '')); // styles everything again
  assert(on.equals(await page.screenshot()), 'marks and first letters after a change');
  assert(!on.equals(off));
  await turn();
  assert(off.equals(await page.screenshot()), 'marks and first letters after the change back');

  // 50 changes that leave the answer as it is, against passes over the whole page.
  for (const rule of ['form:has(.on) b', 'form:has(+ .on) b', 'form:has(~ p > .on) b', 'form :has(.on) b']) {
    // What was read of a sheet that is gone would still count.
    const fresh = await browser.newPage();
    await fresh.setContent(`<!doctype html><style>${rule} { color: red }</style><body>`);
    const passes = await fresh.evaluate(() => {
      document.body.innerHTML = `<form><b>x</b><i class="on"></i>${'<p><label><input type="checkbox"> a</label></p>'.repeat(4000)}</form>`;
      const b = document.querySelector('b'), rows = document.querySelectorAll('p');
      const time = (n, change) => { const start = performance.now(); for (let i = 0; i < n; i++) { change(i); getComputedStyle(b).color; } return performance.now() - start; };
      getComputedStyle(b).color;
      time(2, i => rows[i].classList.toggle('on'));
      const whole = time(5, i => document.documentElement.setAttribute('data-x', i)) / 5;
      return time(50, i => rows[i].classList.toggle('on')) / whole;
    });
    assert(passes < 20, `50 changes below ${rule} take as long as ${passes.toFixed(1)} passes over the page`);
    console.log(`${rule}: ok, 50 changes take as long as ${passes.toFixed(1)} passes over the page`);
    await fresh.close();
  }
  await browser.close();
} finally {
  host.kill();
  await exited;
}
