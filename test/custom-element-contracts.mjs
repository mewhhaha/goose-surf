// Page tests about custom elements: registries, the `is` of built-in
// elements, what the parser makes and what an element's internals say.
import assert from 'node:assert/strict';

// A page's own registry stays with an element, the window's changes with the
// document, and an element without one gets one where it goes.
export const registriesMoveAlong = async ({ page }) => {
  await page.setContent('<!doctype html><iframe id=f></iframe><div id=a></div>');
  assert.deepEqual(await page.evaluate(() => {
    const out = [], own = new CustomElementRegistry(), there = f.contentDocument, theirs = f.contentWindow.customElements;
    const say = r => (r === own ? 'own' : r === customElements ? 'ours' : r === theirs ? 'theirs' : String(r));
    const of = (...nodes) => out.push(nodes.map(n => say(n.customElementRegistry)).join(' '));
    const plain = document.createElement('div'), scoped = document.createElement('div', { customElementRegistry: own });
    scoped.innerHTML = '<x-a><b></b></x-a>';
    of(plain, scoped, scoped.firstChild, scoped.querySelector('b'));
    there.body.append(plain, scoped);
    of(plain, scoped, scoped.firstChild);
    of(plain.cloneNode(), scoped.cloneNode(true).firstChild, document.importNode(plain), document.importNode(scoped, true).firstChild);
    // A shadow root without one, and what is in it.
    const host = document.createElement('div'), root = host.attachShadow({ mode: 'open', customElementRegistry: null });
    root.innerHTML = '<x-a></x-a>';
    root.firstChild.insertAdjacentHTML('afterend', '<x-b></x-b>');
    of(root, root.firstChild, root.lastChild);
    there.body.append(host);
    of(root, root.firstChild);
    // Documents that no window shows have none.
    const inert = document.implementation.createHTMLDocument(''), made = inert.createElement('x-a');
    of(inert, made);
    a.append(made);
    of(made);
    own.initialize(inert);
    of(inert, inert.body, inert.createElement('p'), inert.importNode(a));
    return out;
  }), [
    'ours own own own', 'theirs own own', 'theirs own ours own', 'null null null', 'theirs null',
    'null null', 'ours', 'own own own null',
  ]);
};

// One name can stand for a different class in each registry, and one class for
// a different name.
export const registriesDefineApart = async ({ page }) => {
  await page.setContent('<!doctype html><style>:defined{color:rgb(0,0,1)}:not(:defined){color:rgb(9,0,0)}</style><div id=a><x-a></x-a></div><div id=b></div>');
  assert.deepEqual(await page.evaluate(() => {
    const out = [], own = new CustomElementRegistry(), log = [];
    const root = b.attachShadow({ mode: 'open', customElementRegistry: own });
    root.innerHTML = '<style>:defined{color:rgb(0,0,1)}:not(:defined){color:rgb(9,0,0)}</style><x-a></x-a><x-b></x-b>';
    const outer = a.firstChild, [inner, other] = root.querySelectorAll('x-a, x-b');
    const look = () => out.push([outer, inner, other].map(e => `${e.matches(':defined')} ${getComputedStyle(e).color}`).join(', '));
    look();
    class One extends HTMLElement { constructor() { super(); log.push(`One ${this.localName}`); } }
    class Two extends HTMLElement { connectedCallback() { log.push(`Two ${this.localName}`); } }
    customElements.define('x-a', One);
    look();
    own.define('x-a', Two);
    own.define('x-b', One);
    look();
    out.push(log.splice(0).join());
    out.push([outer instanceof One, inner instanceof Two, other instanceof One, own.getName(One), customElements.getName(One)].join());
    // An element that is made by its class is the window's.
    out.push([new One().localName, root.querySelector('x-b').cloneNode() instanceof One].join());
    out.push(log.splice(0).join());
    try { new Two(); } catch (e) { out.push(e.name); }
    return out;
  }), [
    'false rgb(9, 0, 0), false rgb(9, 0, 0), false rgb(9, 0, 0)',
    'true rgb(0, 0, 1), false rgb(9, 0, 0), false rgb(9, 0, 0)',
    'true rgb(0, 0, 1), true rgb(0, 0, 1), true rgb(0, 0, 1)',
    'One x-a,Two x-a,One x-b', 'true,true,true,x-b,x-a', 'x-a,true', 'One x-a,One x-b', 'TypeError',
  ]);
};

// The `is` that an element was made with counts, not what its attribute says.
export const builtInNames = async ({ page }) => {
  await page.setContent('<!doctype html><p id=parsed is=x-late></p><p id=plain></p><p id=empty is></p>');
  assert.deepEqual(await page.evaluate(() => {
    const out = [], made = document.createElement('p', { is: 'x-late' });
    out.push(made.outerHTML, String(made.hasAttribute('is')), document.createElement('p', 'x-late').outerHTML);
    made.setAttribute('is', 'x-other');
    plain.setAttribute('is', 'x-late');
    out.push([made, parsed, plain, empty].map(e => e.matches(':defined')).join());
    class Late extends HTMLParagraphElement {}
    customElements.define('x-late', Late, { extends: 'p' });
    document.body.append(made);
    out.push([made, parsed, plain, made.cloneNode(), plain.cloneNode()].map(e => e instanceof Late).join());
    out.push([made, parsed, plain, empty].map(e => e.matches(':defined')).join());
    made.removeAttribute('is');
    out.push(made.outerHTML, new Late().outerHTML);
    for (const name of ['font-face', 'x-y']) out.push(`${name} ${document.createElement(name).matches(':defined')}`);
    return out;
  }), ['<p is="x-late"></p>', 'false', '<p></p>', 'false,false,true,false', 'true,true,false,true,false', 'true,true,true,false',
    '<p is="x-late"></p>', '<p is="x-late"></p>', 'font-face true', 'x-y false']);
};

// A constructor sees the page as it is before its element, and can put that
// element somewhere itself.
export const parserConstructs = async ({ page }, base) => {
  const read = async (type, body) => {
    await page.goto(base + '/');
    return page.evaluate(async ([type, body]) => {
      const url = URL.createObjectURL(new Blob([body], { type })), frame = document.createElement('iframe');
      frame.src = url;
      await new Promise(done => { frame.onload = done; document.body.append(frame); });
      return [frame.contentDocument.body.innerHTML.replace(/<script.*?<\/script>/s, '').trim(), ...frame.contentWindow.log];
    }, [type, body]);
  };
  const define = (name, base, tag, inside, more = '') => `customElements.define('${name}', class extends ${base} {
    static observedAttributes = ['class'];
    constructor() { super(); log.push('made'); ${inside} }
    attributeChangedCallback(name, was, now) { log.push(name + ' ' + now); }
    connectedCallback() { log.push('in ' + this.parentNode.localName); }
  }${tag ? `, { extends: '${tag}' }` : ''});${more}`;
  const script = text => `<script>window.log = [];${text}</script>`;
  // The end tag of a paragraph that a constructor made.
  assert.deepEqual(await read('text/html', `<body>${script(define('x-p', 'HTMLParagraphElement', 'p', "this.append('a')"))}<p is=x-p>b</p>c`),
    ['<p is="x-p">ab</p>c', 'made', 'in body']);
  // It is in the page already.
  assert.deepEqual(await read('text/html', `<body><i id=i></i>${script(define('x-d', 'HTMLDivElement', 'div', 'i.append(this)'))}<div class=q is=x-d>b</div>c`),
    ['<i id="i"></i><div class="q" is="x-d">b</div>c', 'made', 'class q', 'in body']);
  // The body and the open formatting elements come first.
  assert.deepEqual(await read('text/html', `${script(define('x-e', 'HTMLElement', '', "log.push(document.body ? document.body.innerHTML : 'none')"))}<x-e class=q></x-e>`),
    ['<x-e class="q"></x-e>', 'made', '', 'class q', 'in body']);
  assert.deepEqual(await read('text/html', `<body>${script(define('x-e', 'HTMLElement', '', 'log.push(document.body.lastChild.localName)'))}<b><i>h</b><x-e></x-e>`),
    ['<b><i>h</i></b><i><x-e></x-e></i>', 'made', 'i', 'in i']);
  // The same in XML.
  assert.deepEqual(await read('application/xhtml+xml', `<html xmlns="http://www.w3.org/1999/xhtml"><head>${script(define('x-e', 'HTMLElement', '', 'log.push(document.body.children.length); window.holder = document.createElement("div"); holder.append(this)'))}</head><body><b/><x-e class="q">t</x-e></body></html>`),
    ['<b xmlns="http://www.w3.org/1999/xhtml"></b><x-e xmlns="http://www.w3.org/1999/xhtml" class="q">t</x-e>', 'made', 1]);
};

// Moving an element to another document tells it, in the order of what
// happened to it. A document's own list of reactions doesn't matter.
export const adoptedReactions = async ({ page }) => {
  await page.setContent('<!doctype html><iframe id=f></iframe>');
  assert.deepEqual(await page.evaluate(() => {
    const log = [], there = f.contentDocument;
    class Inner extends HTMLElement {
      connectedCallback() { log.push('in'); }
      disconnectedCallback() { log.push('out'); }
      adoptedCallback(from, to) { log.push(from === document && to === there ? 'adopted' : 'wrong'); }
    }
    customElements.define('x-inner', Inner);
    customElements.define('x-outer', class extends HTMLElement {
      connectedCallback() { log.push('begin'); there.adoptNode(this.firstChild); log.push('end'); }
    });
    there.adoptNode(new Inner());
    const outer = document.createElement('x-outer');
    outer.append(new Inner());
    document.body.append(outer);
    // One that its constructor gives away can't be used.
    const errors = [];
    window.onerror = (message, url, line, column, error) => { errors.push(error.name); return true; };
    customElements.define('x-away', class extends HTMLElement { constructor() { super(); there.adoptNode(this); } });
    errors.push(document.createElement('x-away').constructor.name);
    return [...log, ...errors];
  }), ['adopted', 'begin', 'in', 'out', 'adopted', 'end', 'NotSupportedError', 'HTMLUnknownElement']);
};

// Internals know the shadow root of a custom element, and hold a role, names
// and a value for it.
export const internalsKeep = async ({ page }) => {
  await page.setContent('<!doctype html><form id=form><fieldset id=set></fieldset></form><label id=label for=c></label>');
  assert.deepEqual(await page.evaluate(() => {
    const out = [];
    class Control extends HTMLElement {
      static formAssociated = true;
      constructor() { super(); this.i = this.attachInternals(); }
    }
    const early = document.createElement('x-c');
    early.attachShadow({ mode: 'open' });
    customElements.define('x-c', Control);
    customElements.upgrade(early);
    const late = new Control(), root = late.attachShadow({ mode: 'closed' });
    out.push(String(early.i.shadowRoot), String(late.i.shadowRoot === root));
    late.id = 'c';
    late.setAttribute('name', 'n');
    set.append(late);
    out.push([set.elements.length, label.control === late, label.form === form, late.i.labels.length].join());
    late.i.setFormValue('v');
    out.push([...new FormData(form)].join());
    late.i.setFormValue(undefined);
    out.push(String([...new FormData(form)].length));
    late.i.role = 'button';
    late.i.ariaLabel = 5;
    late.i.ariaDescribedByElements = [label];
    out.push([late.i.role, typeof late.i.ariaLabel, late.i.ariaHidden, late.role, late.i.ariaDescribedByElements[0] === label, Object.isFrozen(late.i.ariaDescribedByElements)].join());
    late.i.role = null;
    out.push(String(late.i.role));
    late.i.role = 'link';
    late.i.ariaLabel = 'Go';
    return out;
  }), ['null', 'true', '1,true,true,1', 'n,v', '0', 'button,string,,,true,true', 'null']);
  const session = await page.context().newCDPSession(page);
  const { nodes } = await session.send('Accessibility.getFullAXTree');
  assert.ok(nodes.some(n => n.role?.value === 'link' && n.name?.value === 'Go'));
};

// Spelling is checked unless the element, or what it is in, says otherwise.
export const spellcheckSetting = async ({ page }) => {
  await page.setContent('<!doctype html><div id=a><p id=b></p><input id=c type=password></div>');
  assert.deepEqual(await page.evaluate(() => {
    const out = [], look = () => out.push([a, b, c].map(e => e.spellcheck).join());
    look();
    for (const v of ['false', '', 'FALSE', 'x']) { a.setAttribute('spellcheck', v); look(); }
    b.spellcheck = 0;
    look();
    out.push(b.getAttribute('spellcheck'));
    return out;
  }), ['true,true,false', 'false,false,false', 'true,true,false', 'false,false,false', 'true,true,false', 'true,false,false', 'false']);
};
