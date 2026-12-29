// Changes that concern few elements: they must not cost a new style for every
// element, and must leave each with the style that it would get from scratch.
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

// Time is only compared with that of a new style for every element, which the
// same page takes at the same moment.
const cost = async page => {
  const times = await page.evaluate(() => {
    document.head.innerHTML = `<style>${Array.from({length: 400}, (_, i) => `.k${i} b, .t:nth-child(${i + 3}) i { color: rgb(${i % 256}, 0, 0) }`).join('')}</style>`;
    document.body.innerHTML = Array.from({length: 2000}, (_, i) => `<div class="t k${i % 400}"><b>name</b><i>value</i></div>`).join('');
    const last = document.body.lastElementChild.lastElementChild, tests = {};
    const restyled = () => getComputedStyle(last).color;
    const time = (what, change, undo = () => {}) => {
      const all = [];
      for (let i = 0; i < 9; i++) {
        restyled();
        const start = performance.now();
        const made = change(i);
        restyled();
        all.push(performance.now() - start);
        undo(made);
      }
      tests[what] = Math.min(...all);
    };
    const put = (parent, name) => () => parent.appendChild(document.createElement(name)), out = e => e.remove();
    time('everything', i => document.documentElement.setAttribute('data-x', i));
    time('child of <html>', put(document.documentElement, 'x-pane'), out);
    const sheet = css => () => { const e = document.createElement('style'); e.textContent = css; document.head.append(e); return e; };
    time('sheet for no element', sheet('.none { color: red }'), out);
    time('sheet for one element', sheet('.k7:first-child, .t:nth-child(5) > i { color: red }'), out);
    const own = sheet(Array.from({length: 50}, (_, i) => `.own${i} { color: red }`).join(''))().sheet;
    time('insertRule', () => own.insertRule('.none { color: red }', 20), () => own.deleteRule(20));
    const adopted = new CSSStyleSheet();
    document.adoptedStyleSheets = [adopted];
    time('replaceSync', i => adopted.replaceSync(`.none { width: ${i}px }`));
    time('component with a sheet', () => {
      const e = document.createElement('div');
      e.attachShadow({mode: 'open'}).innerHTML = '<style>b { color: red }</style><b>name</b>';
      return document.body.appendChild(e);
    }, out);
    const root = put(document.body, 'div')().attachShadow({mode: 'open'});
    root.innerHTML = '<i>name</i>';
    time('child in a component', put(root, 'b'), out);
    time('class in a component', i => { root.firstElementChild.className = 'c' + i; });
    time('attachShadow', () => { const e = document.body.appendChild(document.createElement('div')); getComputedStyle(e).color; e.attachShadow({mode: 'open'}); return e; }, out);
    const pop = put(document.body, 'div')();
    pop.popover = 'manual';
    pop.showPopover();
    time('hidePopover', () => pop.hidePopover(), () => pop.showPopover());
    return tests;
  });
  for (const [what, ms] of Object.entries(times)) if (what !== 'everything') {
    assert.ok(ms < times.everything / 2, `${what}: ${ms} ms, and ${times.everything} ms for all styles`);
  }
  return Object.keys(times).length - 1;
};

// Every step changes a page made anew. What it comes to is compared with the
// styles after a change that has them all worked out again.
const PAGE = `<head><style>html { font-size: 16px } p { margin: 0 } li { border-top: 3px solid }</style><style>@layer one, two; @layer two { .b { color: rgb(2, 0, 0) } } .c { color: rgb(3, 0, 0) }
@keyframes move { to { width: 50px } } .d { animation: move 9s paused -3s } .e { translate: inherit; border-top: 1px solid } li { border-top: 1px solid }</style></head>
<body><div id=a class="a one"><p class=b>text <b class=c>bold</b></p><p class=d><i class=e>slanted</i></p></div>
<ul id=l><li>1</li><li class=b>2</li><li>3</li></ul></body>`;
const add = (css, parent = 'document.head', before = 'null') => `() => { const e = document.createElement('style'); e.textContent = ${JSON.stringify(css)}; const p = ${parent}; p.insertBefore(e, ${before}); }`;
const STEPS = {
  'child of <html>': () => document.documentElement.appendChild(document.createElement('x-pane')),
  'child of <html>, for a sibling rule': () => {
    document.head.firstChild.textContent = 'body + x-pane { color: red } html:has(> x-pane) b { color: blue } body:last-child i { color: red }';
    getComputedStyle(document.body).color;
    document.documentElement.append(document.createElement('x-pane'));
  },
  'text in <html>': () => document.documentElement.append('text'),
  'sheet': add('.b { color: rgb(9, 0, 0) } p:has(> .c) + .d { width: 40px } li:nth-child(2) { font-size: 20px }'),
  'sheet before the others': add('.c { color: red; background-color: red }', 'document.head', 'p.firstChild'),
  'sheet in <html>': add('.c { color: rgb(9, 0, 0) }', 'document.documentElement'),
  'pseudo-elements': add('li::before { content: "x" } .b::marker { color: red } .b::first-line { color: blue } #l { list-style-type: square }'),
  'inherited values': add('#a { --x: 1px; caret-color: red; text-decoration: underline } #l { font-size: 2em; color: red }'),
  'values that a child asks for': add('.d { translate: 3px } #l { border-top: 5px solid } .b { width: 50% }'),
  'all': add('#a { all: unset }'),
  'root element': add('html { font-size: 20px } #a { width: 10rem }'),
  'every element': add('* { --y: 1 }'),
  'rule for a layer': add('@layer one { .b { color: red; font-size: 9px } } @layer two { .b { background-color: red } }'),
  'layer in front of the others': add('@layer zero { .b { color: red } } @layer zero.x { .b { width: 9px } }', 'document.head', 'p.firstChild'),
  '@media': add('@media (min-width: 1px) { .b { color: red } } @media print { .b { width: 1px } }'),
  '@container': add('#a { container-type: inline-size } @container (min-width: 1px) { .c { color: red } }'),
  '@scope': add('@scope (#a) to (.d) { :scope { color: red } .c { width: 9px } i { width: 9px } }'),
  '@scope by the place of the sheet': () => {
    const e = document.createElement('style');
    e.textContent = '@scope { :scope { color: red } i, li { width: 9px; display: block } }';
    document.querySelector('.d').append(e);
    getComputedStyle(e).color;
    document.querySelector('#l').append(e);
  },
  '@property': add('@property --x { syntax: "<length>"; inherits: false; initial-value: 7px }'),
  '@keyframes': add('@keyframes move { to { width: 90px } }'),
  '@counter-style': add('@counter-style mark { system: cyclic; symbols: "yyyyyy" } #l { list-style-type: mark; list-style-position: inside; width: min-content }'),
  '@function': add('@function --f(--n) { result: calc(var(--n) * 2) } .b { width: --f(9px) }'),
  '@import': add('@import url("data:text/css,.b{color:red}") layer(one); .c { color: blue }') ,
  'container units': add('.b { width: 10cqw }'),
  'sheet removed': () => document.head.lastChild.remove(),
  'sheet moved': () => document.head.prepend(document.head.lastChild),
  'text of a sheet': () => { document.head.lastChild.firstChild.data = '.c { color: rgb(3, 0, 0); width: 3px } .b { color: rgb(4, 0, 0) }'; },
  'sheet disabled': () => { document.head.lastChild.sheet.disabled = true; },
  'sheet for print': () => { document.head.lastChild.media = 'print'; },
  'insertRule': () => document.head.lastChild.sheet.insertRule('.b { color: red; width: 7px }', 1),
  'deleteRule': () => document.head.lastChild.sheet.deleteRule(4),
  'style of a rule': () => document.head.lastChild.sheet.cssRules[2].style.setProperty('color', 'red'),
  'selector of a rule': () => { document.head.lastChild.sheet.cssRules[2].selectorText = '.e'; },
  'adopted sheets': () => {
    const one = new CSSStyleSheet(), two = new CSSStyleSheet();
    one.replaceSync('.b { width: 9px }'); two.replaceSync('.b { width: 8px }');
    document.adoptedStyleSheets = [one, two];
    getComputedStyle(document.querySelector('.b')).width;
    document.adoptedStyleSheets = [two, one];
    getComputedStyle(document.querySelector('.b')).width;
    two.replaceSync('.e { color: red }');
  },
  'sheet and element at once': () => {
    document.head.append(Object.assign(document.createElement('style'), {textContent: '.b + .new { color: red } .new + li { width: 9px } li:last-child { color: blue }'}));
    document.querySelectorAll('li')[1].after(Object.assign(document.createElement('li'), {className: 'new'}));
    document.querySelector('.b').className = 'f';
  },
  'component': () => {
    const e = document.createElement('div'), p = document.querySelector('.d');
    e.attachShadow({mode: 'open'}).innerHTML = '<style>:host { color: red } ::slotted(.d) { width: 9px } b { width: 3px } slot { font-size: 30px }</style><b part=in>x</b><slot></slot>';
    p.replaceWith(e);
    e.append(p);
    getComputedStyle(p).width;
    document.head.append(Object.assign(document.createElement('style'), {textContent: 'div::part(in) { background-color: red }'}));
  },
  'sheet that a slot inherits': () => {
    const e = document.createElement('div'), p = document.querySelector('.d'), sheet = new CSSStyleSheet();
    const root = e.attachShadow({mode: 'open'});
    root.innerHTML = '<slot></slot>';
    root.adoptedStyleSheets = [sheet];
    p.replaceWith(e);
    e.append(p);
    getComputedStyle(p).width;
    sheet.replaceSync('slot { font-size: 30px; --x: 1 }');
  },
  'inside a component': () => {
    const e = document.body.appendChild(document.createElement('div')), root = e.attachShadow({mode: 'open'});
    root.innerHTML = '<style>.x + i { color: red } .x b { width: 9px; display: block } b:last-child { font-size: 30px } u:empty { width: 7px; display: block }</style><p><b>x</b></p><i>y</i><u></u>';
    const [p, i, u] = root.querySelectorAll('p, i, u');
    getComputedStyle(i).color;
    p.className = 'x';
    getComputedStyle(i).color;
    u.append('text');
    getComputedStyle(u).width;
    p.append(document.createElement('b'));
    getComputedStyle(i).color;
    root.prepend(document.createElement('b'), 'text');
  },
  'slot in a component': () => {
    const e = document.createElement('div'), p = document.querySelector('.d'), root = e.attachShadow({mode: 'open'});
    root.innerHTML = '<style>.x { color: red; font-size: 30px } .y ::slotted(p) { width: 9px }</style><section><slot></slot></section>';
    p.replaceWith(e);
    e.append(p);
    getComputedStyle(p).width;
    root.querySelector('section').className = 'x y';
  },
  'part of a component': () => {
    const e = document.body.appendChild(document.createElement('div')), root = e.attachShadow({mode: 'open'});
    root.innerHTML = '<b>x</b>';
    document.head.append(Object.assign(document.createElement('style'), {textContent: 'div::part(in) { background-color: red }'}));
    getComputedStyle(root.firstChild).color;
    root.firstChild.setAttribute('part', 'in');
  },
  'focus in a component that goes': () => {
    document.head.append(Object.assign(document.createElement('style'), {textContent: '#a:focus-within .b { color: red }'}));
    const e = document.querySelector('.d').appendChild(document.createElement('div')), root = e.attachShadow({mode: 'open'});
    root.innerHTML = '<input>';
    root.firstChild.focus();
    getComputedStyle(document.querySelector('.b')).color;
    e.parentNode.remove();
  },
  'attachShadow': () => {
    const [e, other] = Array.from({length: 2}, () => document.querySelector('#a').appendChild(document.createElement('span')));
    document.head.append(Object.assign(document.createElement('style'), {textContent: 'span { width: 9px }'}));
    getComputedStyle(e).color;
    e.attachShadow({mode: 'open'}).innerHTML = '<style>:host { color: red; display: block }</style><b>x</b>';
    other.attachShadow({mode: 'open'});
  },
  'popover': () => {
    document.head.append(Object.assign(document.createElement('style'), {textContent: ':popover-open + p { color: red } :popover-open b { width: 9px; display: block } #a:has(:popover-open) { background-color: red }'}));
    const p = document.querySelector('.b');
    p.popover = 'manual';
    getComputedStyle(p).display;
    p.showPopover();
    getComputedStyle(p).display;
    p.hidePopover();
    getComputedStyle(p).display;
    p.showPopover();
  },
  'popover without :has()': () => {
    document.head.append(Object.assign(document.createElement('style'), {textContent: ':popover-open + p { color: red } :popover-open b { width: 9px; display: block } ::backdrop { color: red }'}));
    const p = document.querySelector('.b');
    p.popover = 'manual';
    getComputedStyle(p).display;
    p.showPopover();
  },
  'modal dialog': () => {
    document.head.append(Object.assign(document.createElement('style'), {textContent: ':modal { color: red } :modal ~ ul { width: 90px } dialog:not(:modal) { color: blue }'}));
    const d = document.createElement('dialog');
    d.innerHTML = '<b>x</b>';
    document.querySelector('#a').after(d);
    d.show();
    getComputedStyle(d).color;
    d.close();
    d.showModal();
    getComputedStyle(d).color;
    d.close();
    getComputedStyle(d).color;
    d.showModal();
  },
  'transition': () => {
    document.head.append(Object.assign(document.createElement('style'), {textContent: '.c { transition: color 1000s steps(2, start); color: rgb(103, 0, 0) }'}));
  },
  // All styles are made anew for this one, so no box may keep an old number.
  'an element styled when asked for': () => {
    const e = document.createElement('style'), a = document.querySelector('#a');
    for (let i = 0; i < 60; i++) { a.className = 'x' + i; a.offsetWidth; }
    document.head.append(e);
    getComputedStyle(e).color;
    a.offsetWidth;
  },
};
const styles = async page => {
  let count = 0;
  for (const [what, step] of Object.entries(STEPS)) {
    await page.goto('about:blank');
    await page.setContent('<!doctype html>' + PAGE);
    const {changed, wrong} = await page.evaluate(async source => {
      const all = root => [...root.querySelectorAll('*')].flatMap(e => [e, ...(e.shadowRoot ? all(e.shadowRoot) : [])]);
      const read = () => new Map(all(document).flatMap(e => [null, '::before', '::after', '::marker', '::first-line', '::backdrop'].map(pseudo => {
        const s = getComputedStyle(e, pseudo), size = e.getBoundingClientRect();
        return [(e.id || e.localName) + (e.className && '.' + e.className) + (pseudo || ''),
          ['color', 'background-color', 'font-size', 'width', 'display', 'content', '--x', '--y', 'translate', 'caret-color', 'animation-name', 'list-style-type', 'text-decoration-line', 'border-top-width'].map(p => p + ': ' + s.getPropertyValue(p)).join('; ') + `; ${size.width} x ${size.height}`];
      })));
      const before = read();
      await eval(source)();
      await new Promise(done => setTimeout(done));
      const after = read();
      document.documentElement.setAttribute('data-x', '');
      const anew = read();
      return {changed: [...after].some(([k, v]) => before.get(k) !== v),
        wrong: [...anew].filter(([k, v]) => after.get(k) !== v).map(([k, v]) => `${k}: ${after.get(k)}\n  should be ${v}`)};
    }, String(step));
    assert.ok(changed, `${what}: nothing changed`);
    assert.deepEqual(wrong, [], what);
    count++;
  }
  return count;
};

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const right = await styles(page);
  await page.goto('about:blank');
  const cheap = await cost(page);
  console.log(`${right} changes left the right styles, ${cheap} were cheap`);
  await browser.close();
} finally {
  host.kill();
  await exited;
}
