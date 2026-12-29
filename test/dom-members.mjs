// Members that only read the tree must say the same to any receiver, in every kind
// of document and in isolated worlds, whether they run their JavaScript or not.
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

// A tree that changes at random, against the same questions asked of
// childNodes and the list of attributes.
const atRandom = () => {
  let seed = 11;
  const any = n => (seed = seed * 16807 % 2147483647) % n, one = list => list[any(list.length)];
  const svg = 'http://www.w3.org/2000/svg', wrong = [];
  const docs = [document, document.implementation.createHTMLDocument(''), new DOMParser().parseFromString('<r/>', 'text/xml')];
  const names = ['id', 'ID', 'class', 'Class', 'viewBox', 'viewbox', 'É'];
  const home = document.body.appendChild(document.createElement('main'));
  const nodes = [home, docs[1].body, docs[2].documentElement];
  const owner = new Map(nodes.map((n, i) => [n, docs[i]]));
  const add = (n, d) => { nodes.push(n); owner.set(n, d); };
  const root = n => { while (n.parentNode) n = n.parentNode; return n; };
  const adopt = (n, d) => { owner.set(n, d); for (const c of n.childNodes) adopt(c, d); };
  for (let step = 0; step < 1500; step++) {
    const d = one(docs), n = one(nodes), to = one(nodes), what = any(9);
    if (what < 2) add(any(3) ? d.createElement(one(['p', 'B', 'svg'])) : d.createTextNode('t'), d);
    else if (what === 2) add(d.createElementNS(one([svg, null]), one(['svg', 'Name'])), d);
    else if (what < 5 && n.nodeType === 1) n.setAttribute(one(names), one(['', 'a', 'b']));
    else if (what === 5 && n.nodeType === 1) n.removeAttribute(one(names));
    else if (what === 6 && n !== home) n.remove();
    else if (to.nodeType === 1 && !docs.some(o => o.body === n || o.documentElement === n) && !n.contains(to)) {
      to.insertBefore(n, any(2) ? to.firstChild : null);
      adopt(n, owner.get(to));
    }
    for (const e of [n, to]) {
      const up = e.parentNode, around = up ? [...up.childNodes] : [e], at = around.indexOf(e), isElement = x => x.nodeType === 1;
      const want = {
        parentElement: up && isElement(up) ? up : null, ownerDocument: owner.get(e), isConnected: docs.includes(root(e)),
        nextElementSibling: around.slice(at + 1).find(isElement) || null,
        previousElementSibling: around.slice(0, at).reverse().find(isElement) || null,
      };
      if (isElement(e)) {
        const kids = [...e.childNodes].filter(isElement), list = e.getAttributeNames();
        const html = e.namespaceURI === 'http://www.w3.org/1999/xhtml' && owner.get(e) !== docs[2];
        const value = name => list.includes(name) ? [...e.attributes].find(a => a.name === name).value : null;
        Object.assign(want, {firstElementChild: kids[0] || null, lastElementChild: kids[kids.length - 1] || null, childElementCount: kids.length,
          id: value('id') || '', localName: e.nodeName.toLowerCase() === 'name' ? 'Name' : e.localName.toString()});
        if (e.namespaceURI !== svg) want.className = value('class') || '';
        for (const name of names) {
          const key = html ? name.replace(/[A-Z]/g, c => c.toLowerCase()) : name;
          if (e.getAttribute(name) !== value(key) || e.hasAttribute(name) !== (value(key) !== null)) wrong.push(`step ${step}: ${name} of ${e.nodeName}`);
        }
        if (e.hasChildNodes() !== e.childNodes.length > 0) wrong.push(`step ${step}: hasChildNodes`);
      }
      for (const k in want) if (e[k] !== want[k]) wrong.push(`step ${step}: ${k} of ${e.nodeName} is ${e[k]}, not ${want[k]}`);
    }
  }
  home.remove();
  return wrong.slice(0, 5);
};

const edges = () => {
  const out = {}, say = f => { try { const v = f(); return v && v.nodeType ? v.nodeName : v; } catch (e) { return `${e.name}: ${e.message}`; } };
  const get = (o, k) => Object.getOwnPropertyDescriptor(o, k).get;
  const E = Element.prototype, N = Node.prototype, D = Document.prototype, text = document.createTextNode('t'), attr = document.createAttribute('q');
  const illegal = {};
  for (const [k, f] of Object.entries({getAttribute: E.getAttribute, hasAttribute: E.hasAttribute, id: get(E, 'id'), className: get(E, 'className'), attributes: get(E, 'attributes'),
    documentElement: get(D, 'documentElement'), body: get(D, 'body'), head: get(D, 'head'), getElementById: D.getElementById, parentElement: get(N, 'parentElement'), ownerDocument: get(N, 'ownerDocument'),
    isConnected: get(N, 'isConnected'), hasChildNodes: N.hasChildNodes, childNodes: get(N, 'childNodes')})) {
    const others = [undefined, null, {}, Object.create(document.body), new Proxy(document.body, {})];
    if (f !== get(N, 'parentElement') && f !== get(N, 'ownerDocument') && f !== get(N, 'isConnected') && f !== N.hasChildNodes && f !== get(N, 'childNodes')) others.push(text, attr);
    illegal[k] = others.every(o => say(() => f.call(o, 'id')) === 'TypeError: Illegal invocation');
  }
  out.illegal = Object.keys(illegal).filter(k => !illegal[k]);
  const e = document.createElement('p');
  e.setAttribute('null', 'n'); e.setAttribute('undefined', 'u'); e.setAttribute('1', 'one'); e.setAttribute('empty', '');
  out.names = [null, 1, 'empty', 'none', '', {toString: () => 'NULL'}].map(k => say(() => e.getAttribute(k)));
  out.missing = [() => e.getAttribute(), () => e.hasAttribute(), () => document.getElementById(), () => e.matches(), () => e.querySelector()].map(say);
  out.symbol = say(() => e.getAttribute(Symbol('s'))).startsWith('TypeError');
  // A name that is converted can change what is asked.
  out.converted = say(() => e.getAttribute({toString() { e.setAttribute('late', 'yes'); return 'late'; }}));
  out.given = [say(() => e.getAttribute(undefined)), e.hasChildNodes(1), document.getElementById('')];

  const box = document.body.appendChild(document.createElement('div')), shadow = box.attachShadow({mode: 'closed'});
  shadow.innerHTML = '<i id="in"><b></b></i>';
  const inner = shadow.firstChild, template = document.createElement('template');
  template.innerHTML = '<u><template><s></s></template></u>';
  const u = template.content.firstChild, s = u.firstChild.content.firstChild;
  out.shadow = [inner.parentElement, inner.isConnected, inner.ownerDocument === document, document.getElementById('in'), shadow.firstElementChild === inner];
  out.template = [u.parentElement, u.isConnected, u.ownerDocument === document, u.ownerDocument.defaultView, s.ownerDocument === u.ownerDocument];
  box.remove();
  out.taken = [inner.isConnected, inner.ownerDocument === document];

  const other = document.implementation.createHTMLDocument(''), loose = other.createElement('p'), child = loose.appendChild(other.createElement('b'));
  out.other = [loose.ownerDocument === other, child.ownerDocument === other, document.adoptNode(loose).ownerDocument === document, child.ownerDocument === document];
  const frame = document.body.appendChild(document.createElement('iframe')), w = frame.contentWindow, d = w.document;
  const far = d.createElement('p');
  far.id = 'far';
  out.frame = [far.ownerDocument === d, get(N, 'ownerDocument').call(far) === d, get(w.Node.prototype, 'ownerDocument').call(e) === document,
    E.getAttribute.call(far, 'ID'), D.getElementById.call(d, 'far'), get(D, 'body').call(d) === d.body];
  frame.remove();
  out.gone = [far.ownerDocument === d, far.isConnected];

  const xml = new DOMParser().parseFromString('<r A="1" a="2" xmlns:p="urn:p" p:id="3"><p:k/></r>', 'text/xml'), r = xml.documentElement;
  out.xml = [r.getAttribute('A'), r.getAttribute('a'), r.id, r.getAttribute('p:id'), r.getAttribute('id'), r.firstElementChild.localName, xml.body];
  const html = '<html xmlns="http://www.w3.org/1999/xhtml"><head/><p/><frameset/><body/></html>';
  out.body = [html, '<html/>', html.replace('<html', '<svg').replace('</html', '</svg')].map(t => new DOMParser().parseFromString(t, 'text/xml').body?.localName ?? null);
  const empty = document.implementation.createDocument(null, null);
  out.empty = [empty.documentElement, empty.body, empty.childElementCount, empty.firstElementChild, empty.ownerDocument];
  // What a page puts on a document is not what its other members look at.
  Object.defineProperty(other, 'documentElement', {value: 'mine'});
  Object.defineProperty(other, 'compatMode', {value: 'BackCompat'});
  other.body.innerHTML = '<p class="A"></p>';
  out.shadowed = [other.documentElement, say(() => other.body)];

  // Attributes that change in a loop over them.
  const many = document.createElement('p'), seen = [];
  for (let i = 0; i < 6; i++) many.setAttribute('a' + i, i);
  for (const a of many.attributes) { seen.push(a.name + many.getAttribute(a.name)); many.removeAttribute(a.name); }
  out.loop = [seen.join(), many.getAttributeNames().join(), many.attributes === many.attributes, many.childNodes === many.childNodes];
  return out;
};
const want = {
  illegal: [], names: ['n', 'one', '', null, null, 'n'],
  missing: ["getAttribute' on 'Element'", "hasAttribute' on 'Element'", "getElementById' on 'Document'", "matches' on 'Element'", "querySelector'"],
  symbol: true, converted: 'yes', given: ['u', false, null],
  shadow: [null, true, true, null, true], template: [null, false, false, null, true], taken: [false, true],
  other: [true, true, true, true], frame: [true, true, true, 'far', null, true], gone: [true, false],
  xml: ['1', '2', '', '3', null, 'k', null], body: ['frameset', null, null], empty: [null, null, 0, null, null],
  shadowed: ['mine', 'BODY'], loop: ['a00,a22,a44', 'a1,a3,a5', true, true],
};

// A page may put its own members in place, on a prototype or on one node.
const replaced = () => {
  const e = document.createElement('p'), f = document.createElement('p'), out = [], proto = Element.prototype, was = proto.getAttribute;
  const ask = n => [n.getAttribute('id'), n.parentElement, n.ownerDocument === document].join();
  e.id = f.id = 'x';
  for (let i = 0; i < 40; i++) ask(e);
  Object.defineProperty(e, 'parentElement', {value: 'own', configurable: true});
  out.push(ask(e), ask(f));
  proto.getAttribute = function (name) { return 'new ' + was.call(this, name); };
  out.push(ask(e), ask(f));
  proto.getAttribute = was; delete e.parentElement;
  customElements.define('x-own', class extends HTMLElement { get ownerDocument() { return 'mine'; } getAttribute(n) { return `<${super.getAttribute(n)}>`; } });
  const x = document.createElement('x-own');
  x.id = 'y';
  out.push(ask(e), [x.getAttribute('id'), x.ownerDocument, x.id].join());
  return out;
};

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage(), session = await page.context().newCDPSession(page);
  const isolated = async f => {
    const {frameTree} = await session.send('Page.getFrameTree');
    const {executionContextId: contextId} = await session.send('Page.createIsolatedWorld', {frameId: frameTree.frame.id, worldName: 'apart'});
    const {result, exceptionDetails} = await session.send('Runtime.evaluate', {expression: `(${f})()`, contextId, returnByValue: true});
    assert.equal(exceptionDetails, undefined);
    return result.value;
  };
  for (const [where, run] of [['page', f => page.evaluate(f)], ['isolated world', isolated]]) {
    for (const doctype of ['<!doctype html>', '']) {
      await page.setContent(doctype + '<body>');
      assert.deepEqual(await run(atRandom), [], where);
      const got = await run(edges);
      // Chromium names the interface of querySelector as well.
      got.missing = got.missing.map((m, i) => (m.startsWith(`TypeError: Failed to execute '${want.missing[i]}`) && m.endsWith(': 1 argument required, but only 0 present.') ? want.missing[i] : m));
      assert.deepEqual(got, want, where);
    }
  }
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(replaced), ['x,own,true', 'x,,true', 'new x,own,true', 'new x,,true', 'x,,true', '<y>,mine,y']);

  // Which case selectors keep depends on the document that a node is in.
  await page.setContent('<body><p class="Aa">');
  assert.deepEqual(await page.evaluate(() => {
    const p = document.querySelector('p'), strict = new DOMParser().parseFromString('<!doctype html><p class="Aa">', 'text/html').querySelector('p');
    const ask = e => [e.matches('.aa'), !!e.closest('.AA'), !!e.parentNode.querySelector('.aA')].join();
    const out = [ask(p), ask(strict)];
    strict.ownerDocument.adoptNode(p); document.body.append(strict);
    strict.after('t');
    return [...out, ask(strict)];
  }), ['true,true,true', 'false,false,false', 'true,true,true']);

  // Next to nodeType, which never runs JavaScript. The loop is in a generator, which isn't compiled, so
  // that what the compiler makes of either doesn't count. Before, these took 3.5, 6.5 and 14 times as long.
  // A page of its own, as attributes takes the long way once there was a frame.
  const fresh = await browser.newPage();
  await fresh.setContent('<!doctype html><body>' + '<p role="x"></p>'.repeat(100) + '<p id="last">');
  const cost = await fresh.evaluate(() => {
    const all = [...document.querySelectorAll('p')], out = {}, Generator = Object.getPrototypeOf(function* () {}).constructor;
    const time = what => {
      const f = Generator('all', `const d = document; let n = 0; for (let k = 0; k < 150; k++) for (let i = 0; i < all.length; i++) { const e = all[i]; if (${what}) n++; } yield n;`);
      return Math.min(...Array.from({length: 7}, () => { const s = performance.now(); f(all).next(); return performance.now() - s; }));
    };
    const control = time('e.nodeType');
    for (const what of ['e.attributes', "d.getElementById('last')", "e.matches('b')"]) out[what] = time(what) / control;
    return out;
  });
  console.log(cost);
  const most = {'e.attributes': 2.5, "d.getElementById('last')": 3, "e.matches('b')": 11};
  for (const [what, times] of Object.entries(cost)) assert(times < most[what], `${what} takes ${times.toFixed(1)} times as long as nodeType`);
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
