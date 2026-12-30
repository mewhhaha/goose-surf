// Two everyday changes, split into their parts, to see which part is slow. Median ms of 60 changes, each followed by a read of a size.
//   [BUILD=dir] node tools/perf/findings/batch-13/split.mjs [chat|components] [--chromium]
import { open } from '../all-2/lib.mjs';
const only = process.argv.slice(2).find(a => !a.startsWith('--'));
const message = `const el = (t, c, x) => { const e = document.createElement(t); e.className = c; e.textContent = x; return e; };
  const text = 'some words of a message that fill about one line or two of the list ';
  const message = i => { const d = el('div', 'msg', ''); d.append(el('b', 'who', 'Ann'), el('span', 'text', i + text.repeat(1 + i % 3))); return d; };
  for (let i = 0; i < 200; i++) m.append(message(i));`;
const row = (style, body) => `customElements.define('x-row', class extends HTMLElement { constructor() { super(); this.attachShadow({mode: 'open'}); }
  connectedCallback() { this.shadowRoot.innerHTML = '${style}${body}'; } });
  const list = i => Array.from({length: 20}, (_, k) => { const e = document.createElement('x-row'); e.textContent = 'row ' + k + i; return e; });`;
const sheet = '<style>:host{display:block;padding:4px}b{color:#246}</style>', inner = '<b>name</b> <slot></slot>', box = '#m{height:500px;overflow:auto}';
const cases = { chat: {
    'append':                       ['', message, 'm.append(message(i))'],
    'append, in a scroller':        [box, message, 'm.append(message(i))'],
    'append, remove the first':     ['', message, 'm.append(message(i)); m.firstChild.remove()'],
    'the same, in a scroller':      [box, message, 'm.append(message(i)); m.firstChild.remove()'],
    'append, scroll to the end':    [box, message, 'm.append(message(i)); m.scrollTop = 1e9'],
    'append, remove, scroll':       [box, message, 'm.append(message(i)); m.firstChild.remove(); m.scrollTop = 1e9'],
    'remove the first':             ['', message + 'for (let i = 0; i < 80; i++) m.append(message(i));', 'm.firstChild.remove()'],
    'remove the last':              ['', message + 'for (let i = 0; i < 80; i++) m.append(message(i));', 'm.lastChild.remove()'],
    'insert as the first':          ['', message, 'm.prepend(message(i))'],
    'append, change the first':     ['', message, 'm.append(message(i)); m.firstChild.lastChild.textContent = i'],
    'append, remove, 800 messages': ['', message + 'for (let i = 0; i < 600; i++) m.append(message(i));', 'm.append(message(i)); m.firstChild.remove()'],
    'scroll only':                  [box, message, 'm.scrollTop = i % 2 ? 1e9 : 0'] },
  components: {
    'shadow root with a style':     ['', row(sheet, inner), 'm.replaceChildren(...list(i))'],
    'shadow root without a style':  ['', row('', inner), 'm.replaceChildren(...list(i))'],
    'an empty style':               ['', row('<style></style>', inner), 'm.replaceChildren(...list(i))'],
    'style, no size read':          ['', row(sheet, inner), 'm.replaceChildren(...list(i))', 1],
    'one adopted sheet':            ['', row('', inner).replace('this.shadowRoot.inner', 'this.shadowRoot.adoptedStyleSheets = [sheet]; this.shadowRoot.inner') + `const sheet = new CSSStyleSheet; sheet.replaceSync(':host{display:block;padding:4px}b{color:#246}');`, 'm.replaceChildren(...list(i))'],
    'text in the shadow root':      ['', row('', '').replace("innerHTML = ''", "textContent = 'x'"), 'm.replaceChildren(...list(i))', 1],
    'an empty shadow root':         ['', row('', '').replace("this.shadowRoot.innerHTML = '';", ''), 'm.replaceChildren(...list(i))', 1],
    'no call of attachShadow':      ['', row('', '').replace("this.shadowRoot.innerHTML = '';", '').replace("this.attachShadow({mode: 'open'});", ''), 'm.replaceChildren(...list(i))', 1],
    'plain elements':               ['', `const list = i => Array.from({length: 20}, (_, k) => { const e = document.createElement('p'); e.textContent = 'row ' + k + i; return e; });`, 'm.replaceChildren(...list(i))', 1],
    'plain elements, innerHTML':    ['', `const list = i => Array.from({length: 20}, (_, k) => { const e = document.createElement('p'); e.innerHTML = '<b>name</b> ' + k + i; return e; });`, 'm.replaceChildren(...list(i))', 1],
    'made, not inserted':           ['', row('', inner), 'list(i)', 1],
    'no shadow root':               ['b{color:#246}.r{padding:4px}', '', `m.innerHTML = ('<div class=r><b>name</b> row ' + i + '</div>').repeat(20)`] } };
const { context, close } = await open();
for (const [group, set] of Object.entries(cases)) {
  if (only && only !== group) continue;
  for (const [name, [css, setup, change, blind]] of Object.entries(set)) {
    const page = await context.newPage();
    await page.setContent(`<!doctype html><title>x</title><style>${css}</style><main id=m></main>`);
    console.log(group.padEnd(11), name.padEnd(30), await page.evaluate(async ([setup, change, blind]) => {
      const go = (0, eval)(`(() => { const m = document.getElementById('m'); ${setup}\nreturn i => { ${change}; }; })()`), times = [];
      for (let i = 0; i < 70; i++) {
        document.body.offsetHeight;
        const from = performance.now(); go(i); if (!blind) document.body.offsetHeight; times.push(performance.now() - from);
        await new Promise(done => setTimeout(done, 0));
      }
      return times.slice(10).sort((a, b) => a - b)[30].toFixed(2);
    }, [setup, change, blind]));
    await page.close();
  }
}
await close();
