// Rules such as `.x > * ~ *` are looked for by the class of the parent. They must
// still reach all that they match, and must not be tried on everything else.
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

  // Changes at random: what the styles say against what matches() says, which
  // doesn't look rules up. In quirks mode classes match in any case.
  for (const mode of ['<!doctype html>', '']) {
    await page.setContent(mode + '<body>');
    const wrong = await page.evaluate(([rules, names]) => {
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
    for (let step = 0; step < 250; step++) {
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
    }, [[
      '.x > :not([hidden]) ~ :not([hidden])', '.x > * + *', '.x > * ~ *', '.x > *', '.x.y > * + *', 'div.x > * ~ *', 'p > * + *',
      ':where(.x > :not(:last-child))', ':is(.x > * ~ .y)', ':where(:is(.x) > * + *)', ':is(.x, .y) > * + *', ':not(.x) > * + *', ':not(.x > * + *)',
      ':is(.x > * + *, .y > :first-child)', ':where(.x) > .y ~ *', '.x * > * + *', '.x > * + * > *', '.x > .y + * ~ *', '.x + * > * + *',
      '* + :where(.x > *)', '[hidden]:where(.x > * ~ *)', '.X > * + *', '[class~="X" i] > * + *', '.x > :nth-child(2n)', '.x:first-child > * ~ *',
    ], mode ? ['x', 'y'] : ['x', 'y', 'X']]);
    assert.deepEqual(wrong, []);
  }

  // Where such a rule comes among others, and what it says in trees and scopes.
  await page.setContent('<!doctype html><body>');
  const places = await page.evaluate(() => {
    const z = (sheet, body, find = 'i', part) => {
      document.body.innerHTML = `<style>${sheet}</style>${body}`;
      return getComputedStyle(document.querySelector(find), part).zIndex;
    };
    const list = '<div class="x y"><b></b><i class="c"></i></div>';
    const tree = (sheet, find, cls = 'x', inner = '<b></b><i></i>') => {
      document.body.innerHTML = '<style>.x > * + * { z-index: 1 }</style><section><u></u><s></s></section>';
      const h = document.querySelector('section');
      h.className = cls;
      h.attachShadow({mode: 'open'}).innerHTML = `<style>${sheet}</style>${inner}`;
      return getComputedStyle(h.shadowRoot.querySelector(find) || h.querySelector(find)).zIndex;
    };
    return {
      order: z('.x > * + * { z-index: 1 } .y > * + * { z-index: 2 }', list),
      specificity: z('.x.y > * + * { z-index: 1 } .y > * + * { z-index: 2 }', list),
      where: z('i { z-index: 1 } :where(.x > * + *) { z-index: 2 }', list),
      layers: z('@layer a, b; @layer b { .x > * + * { z-index: 1 } } @layer a { .c { z-index: 2 } }', list),
      nested: z('.x { > * + * { z-index: 1 } } .y { & > * ~ * { z-index: 2 } }', list),
      pseudo: z('.x > * + *::before { content: ""; z-index: 3 }', list, 'i', '::before'),
      scope: z('@scope (.x) { :scope > * + * { z-index: 4 } }', list),
      light: tree('', 's', 'x', '<slot></slot>'),
      others: tree('', 'i'),
      own: tree('.y > * + * { z-index: 5 }', 'i', 'x', '<p class="y"><b></b><i></i></p>'),
      host: tree(':host(.x) > * + * { z-index: 6 }', 'i'),
      hostOr: tree(':is(:host, .x) > * + * { z-index: 7 }', 'i', ''),
      slotted: tree('::slotted(* + *) { z-index: 8 }', 's', '', '<slot></slot>'),
    };
  });
  assert.deepEqual(places, {order: '2', specificity: '1', where: '1', layers: '1', nested: '2', pseudo: '3', scope: '4',
    light: '1', others: 'auto', own: '5', host: '6', hostOr: '7', slotted: 'auto'});

  // Rules that a script adds, changes and removes, against a pass over the
  // whole page.
  assert.deepEqual(await page.evaluate(() => {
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
    for (const select of ['.space-y-4 > :not([hidden]) ~ :not([hidden])', ':where(.space-y-4 > :not(:last-child))', '.space-y-4 > * + *::before']) for (const inside of [false, true]) {
      for (const [what, change] of Object.entries(CHANGES)) for (const order of ['C', 'CF', 'FC', 'C F', 'F C', 'FCF']) for (const was of ['', 'space-y-4']) {
        document.adoptedStyleSheets = [];
        document.head.replaceChildren();
        document.body.innerHTML = '<div></div>';
        const root = inside ? document.body.firstChild.attachShadow({mode: 'open'}) : document.body.firstChild;
        const rule = i => `${select} { z-index: ${i}; ${['order: 1', 'orphans: 7', 'order: 3', 'order: 4', 'orphans: 5', 'order: 6'][i]} }`;
        root.innerHTML = `<style>${rule(0)}${rule(1)}</style><section class="${was}"><b></b><b hidden></b><b></b><b></b></section><p><b></b><b></b></p>`;
        const read = () => [...root.querySelectorAll('b')].map(e => ['', '::before'].map(part => {
          const s = getComputedStyle(e, part);
          return s.zIndex + s.order + s.orphans;
        })).join();
        const sheet = root.querySelector('style').sheet;
        read();
        for (const step of order) {
          if (step === 'C') change(sheet, rule, inside ? root : document);
          else if (step === 'F') root.querySelector('section').classList.toggle('space-y-4');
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

  // 6,000 of them, none of which is about the page, against as many that name a class.
  const slower = await page.evaluate(() => {
    const time = end => {
      document.head.innerHTML = `<style>${Array.from({length: 6000}, (_, i) => `.space-${i} > ${end} { margin-top: ${i}px }`).join('\n')}</style>`;
      document.body.innerHTML = '<div class="a"><p></p><p></p><p></p></div>'.repeat(4000);
      document.body.offsetHeight;
      const times = [];
      for (let i = 0; i < 3; i++) {
        document.documentElement.setAttribute('data-x', i); // styles everything again
        const start = performance.now();
        document.body.offsetHeight;
        times.push(performance.now() - start);
      }
      return Math.min(...times);
    };
    return time(':not([hidden]) ~ :not([hidden])') / time('.item ~ .item');
  });
  assert(slower < 5, `rules for siblings below a class take ${slower.toFixed(1)} times as long as those that name a class`);
  console.log(`parent class rules: ok, ${slower.toFixed(1)} times the time of rules that name a class`);
  await browser.close();
} finally {
  host.kill();
  await exited;
}
