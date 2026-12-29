// html(n): the page. setup(n): not timed. run(n): timed in the page. shot: time the screenshot after run instead.
const rows = (n, inner = i => `row ${i} <b>some text</b>`) => Array.from({ length: n }, (_, i) => `<div class="row" id="r${i}">${inner(i)}</div>`).join('');
const page = (css, body) => `<!doctype html><style>body{margin:0;font:14px Arial}${css}</style>${body}`;

export const cases = {
  adopted: {
    what: 'n custom elements that each adopt one shared style sheet of 40 rules, as Lit does',
    sizes: [100, 200, 400], memory: true,
    html: () => page('', '<main></main>'),
    setup: () => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(Array.from({ length: 40 }, (_, i) => `.part-${i} { display: inline-flex; padding: ${i}px 4px; color: rgb(${i}, 20, 30); }`).join('\n'));
      customElements.define('x-item', class extends HTMLElement {
        connectedCallback() { const r = this.attachShadow({ mode: 'open' }); r.adoptedStyleSheets = [sheet]; r.innerHTML = '<span class="part-3">item</span>'; }
      });
    },
    run: n => { document.querySelector('main').innerHTML = '<x-item></x-item>'.repeat(n); document.body.offsetHeight; },
  },
  flip: {
    what: 'FLIP list move: for each of n rows, read its rect and start a transform animation (Svelte animate:flip, Vue TransitionGroup)',
    sizes: [100, 200, 400],
    html: n => page('.row{padding:8px;border-bottom:1px solid #ddd}', rows(n)),
    run: () => { for (const e of document.querySelectorAll('.row')) { const r = e.getBoundingClientRect(); e.animate([{ transform: `translate(0,${r.height}px)` }, { transform: 'none' }], { duration: 10000 }); } },
  },
  startAnimations: {
    what: 'the same n animations started without reading layout in between',
    sizes: [100, 200, 400],
    html: n => page('.row{padding:8px;border-bottom:1px solid #ddd}', rows(n)),
    run: () => { for (const e of document.querySelectorAll('.row')) e.animate([{ transform: 'translate(0,30px)' }, { transform: 'none' }], { duration: 10000 }); document.body.getBoundingClientRect(); },
  },
  transformRead: {
    what: '50 times: write style.transform on one row, read the rect of another (drag and drop), with n rows',
    sizes: [250, 500, 1000],
    html: n => page('.row{padding:8px;border-bottom:1px solid #ddd}', rows(n)),
    run: () => { for (let i = 0; i < 50; i++) { r1.style.transform = `translate(0,${i}px)`; r5.getBoundingClientRect(); } },
  },
  widthRead: {
    what: '20 times: resize a side bar, read a width, beside a scrolling list of n rows with a fixed width',
    sizes: [250, 500, 1000],
    html: n => page('.app{display:flex;height:100vh}aside{width:200px}.list{width:360px;overflow:auto}.main{flex:1}.row{padding:8px}', `<div class="app"><aside id="side"></aside><div class="list" id="list">${rows(n)}</div><div class="main"></div></div>`),
    run: () => { for (let i = 0; i < 20; i++) { side.style.width = 200 + i + 'px'; list.offsetWidth; } },
  },
  insertRule: {
    what: 'n rules put into a style element one by one with insertRule, as emotion and styled-components do in production',
    sizes: [100, 200, 400],
    html: () => page('', '<style id="s"></style><p>text'),
    run: n => { const sheet = s.sheet; for (let i = 0; i < n; i++) sheet.insertRule(`.css-${i}{display:inline-flex;align-items:center;padding:${i % 20}px 8px;color:rgb(${i % 255},20,30);transition:color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms;}`, sheet.cssRules.length); document.body.offsetHeight; },
  },
  tableRow: {
    what: 'prepend one row to a table of n rows, then read the layout',
    sizes: [250, 500, 1000],
    html: n => page('table{border-collapse:collapse;width:100%}td{padding:6px;border-bottom:1px solid #ddd}', `<table><tbody id="tb">${Array.from({ length: n }, (_, i) => `<tr><td>${i}</td><td><a>pretty red table ${i}</a></td><td>${i / 7}</td><td><span>done</span></td></tr>`).join('')}</tbody></table>`),
    run: () => { tb.insertBefore(tb.rows[0].cloneNode(true), tb.firstChild); document.body.getBoundingClientRect(); },
  },
  computedOneTransition: {
    what: 'control for the next: 50 times append a child, then read transitionDuration, when an element has "transition: color .2s"',
    sizes: [250, 500, 1000],
    html: n => page('.row{padding:8px}.btn{transition:color .2s}', `<button class="btn">x</button><p id="out"></p>${rows(n)}`),
    run: () => { for (let i = 0; i < 50; i++) { out.append(document.createElement('i')); getComputedStyle(out).transitionDuration; } },
  },
  computedTwoTransitions: {
    what: 'the same when the element has "transition: color .2s, opacity .2s" (as Element Plus, MUI and Bootstrap buttons do)',
    sizes: [250, 500, 1000],
    html: n => page('.row{padding:8px}.btn{transition:color .2s,opacity .2s}', `<button class="btn">x</button><p id="out"></p>${rows(n)}`),
    run: () => { for (let i = 0; i < 50; i++) { out.append(document.createElement('i')); getComputedStyle(out).transitionDuration; } },
  },
  bigLiteral: {
    what: 'n object literals of 32 properties, the size of a Vue vnode',
    sizes: [5000, 10000, 20000],
    run: `n => { const make = v => ({ ${Array.from({ length: 32 }, (_, i) => `p${i}: v`).join(', ')} }); const keep = []; for (let i = 0; i < n; i++) keep[i & 1023] = make(i); return keep.length; }`,
  },
  smallLiteral: {
    what: 'control: 2n object literals of 16 properties',
    sizes: [5000, 10000, 20000],
    run: `n => { const make = v => ({ ${Array.from({ length: 16 }, (_, i) => `p${i}: v`).join(', ')} }); const keep = []; for (let i = 0; i < 2 * n; i++) keep[i & 1023] = make(i); return keep.length; }`,
  },
  styleWrites: {
    what: 'n rows with four inline declarations; write width and background-color of each once (bars of a chart or progress list)',
    sizes: [250, 500, 1000],
    html: n => page('.bar{height:3px}', Array.from({ length: n }, (_, i) => `<div class="bar" style="width: ${i % 100}px; background-color: rgb(1, 2, 3); margin-left: 2px; opacity: 0.9"></div>`).join('')),
    run: () => { let i = 0; for (const e of document.querySelectorAll('.bar')) { e.style.width = i++ % 90 + 'px'; e.style.backgroundColor = '#abc'; } document.body.offsetHeight; },
  },
  attributes: {
    what: 'n new buttons, each with classList.add, style.setProperty and four setAttribute calls',
    sizes: [250, 500, 1000],
    run: n => { const f = document.createDocumentFragment(); for (let i = 0; i < n; i++) { const e = document.createElement('button'); e.classList.add('btn'); e.style.setProperty('--i', i); e.setAttribute('role', 'tab'); e.setAttribute('aria-selected', 'false'); e.setAttribute('data-id', i); e.setAttribute('tabindex', '-1'); f.append(e); } document.body.append(f); },
  },
  derived: {
    what: 'n custom elements three classes deep created with innerHTML (Lit: ReactiveElement, LitElement, own class)',
    sizes: [1000, 2000, 4000],
    setup: () => {
      class A extends HTMLElement { constructor() { super(); this.a = new Map(); this.b = 1; } }
      class B extends A { constructor() { super(...arguments); this.c = { host: this }; } }
      customElements.define('x-deep', class extends B { constructor() { super(); this.n = 0; } });
    },
    run: n => { document.body.innerHTML = '<x-deep></x-deep>'.repeat(n); },
  },
  observed: {
    what: 'n rows appended one by one while a MutationObserver watches the document (dialogs, analytics, browser automation)',
    sizes: [1000, 2000, 4000],
    setup: () => { new MutationObserver(l => { window.seen = l.length; }).observe(document, { childList: true, subtree: true, attributes: true }); },
    run: async n => { for (let i = 0; i < n; i++) { const e = document.createElement('div'); e.className = 'row'; e.textContent = 'x'; document.body.append(e); } await 0; },
  },
  notObserved: {
    what: 'control: the same without the observer',
    sizes: [1000, 2000, 4000],
    run: async n => { for (let i = 0; i < n; i++) { const e = document.createElement('div'); e.className = 'row'; e.textContent = 'x'; document.body.append(e); } await 0; },
  },
  offsetTopDeep: {
    what: 'offsetTop of n items inside 25 nested elements, as scroll spies and tables read it',
    sizes: [250, 500, 1000],
    html: n => page('.row{padding:4px}', '<div>'.repeat(25) + rows(n) + '</div>'.repeat(25)),
    run: () => { let s = 0; for (const e of document.querySelectorAll('.row')) s += e.offsetTop; return s; },
  },
  cancelAnimations: {
    what: 'n running opacity animations, cancelled one after another (a filtered list with fades)',
    sizes: [100, 200, 400],
    html: n => page('.row{padding:8px}', rows(n)),
    setup: () => { window.running = [...document.querySelectorAll('.row')].map(e => e.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 60000 })); },
    run: () => { for (const a of running) a.cancel(); },
  },
  textInFlex: {
    what: '20 times: change the text of one cell and read its height, beside n flex rows (counter, live value)',
    sizes: [250, 500, 1000],
    html: n => page('.row{display:flex;gap:8px;padding:8px}.row b{flex:1}', '<p id="v">0</p>' + rows(n, i => `<b>name ${i}</b><span>value</span>`)),
    run: () => { for (let i = 0; i < 20; i++) { v.textContent = i; v.getBoundingClientRect(); } },
  },
  shadowAdd: {
    what: 'add one more custom element and read its height, in a page of n custom elements that each have a shadow root with the same 40 rules in a style element',
    sizes: [100, 200, 400],
    html: () => page('', '<p id="v">0</p><main></main>'),
    setup: n => {
      const css = Array.from({ length: 40 }, (_, i) => `:host([size="${i}"]) span { padding: ${i}px 4px; } .part { color: rgb(${i}, 20, 30); }`).join('');
      document.querySelector('main').innerHTML = '<x-item></x-item>'.repeat(n);
      for (const e of document.querySelectorAll('x-item')) e.attachShadow({ mode: 'open' }).innerHTML = `<style>${css}</style><span class="part">item</span>`;
      document.body.offsetHeight;
    },
    run: () => { const e = document.createElement('x-item'); e.attachShadow({ mode: 'open' }).innerHTML = document.querySelector('x-item').shadowRoot.innerHTML; document.body.append(e); e.getBoundingClientRect(); },
  },
};
