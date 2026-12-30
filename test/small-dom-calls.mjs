// Token lists, dataset and small innerHTML have short ways of their own, and give
// what a plain model of them gives, whoever watches. KS_HOST names a native host;
// COMPARE_CHROMIUM a browser to compare with; without either the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST, reference = process.env.COMPARE_CHROMIUM;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const same = async (page, name, f, want) => assert.deepEqual(await page.evaluate(f), want, name);
try {
  const browser = reference ? await chromium.launch({executablePath: reference}) : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');

  await same(page, 'random token lists', () => {
    let seed = 5;
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n, pick = a => a[rnd(a.length)];
    const names = ['a', 'b', 'ab', 'é', '😀', 'A', '0', 'length'], gaps = [' ', '  ', '\t', '\n', '\f', '\r'];
    const e = document.createElement('div'), list = e.classList, tokens = () => [...new Set((e.getAttribute('class') || '').split(/[ \t\n\f\r]+/).filter(Boolean))];
    for (let round = 0; round < 4000; round++) {
      const t = pick(names), was = tokens(), raw = e.getAttribute('class');
      let want = was, got, answer;
      switch (rnd(8)) {
        case 0: { const v = pick([' ', '']) + Array.from({length: rnd(6)}, () => pick(names)).join(pick(gaps)) + pick(['', '\n']); e.className = v; if (e.getAttribute('class') !== v) return 'className'; continue; }
        case 1: e.removeAttribute('class'); continue;
        case 2: want = was.includes(t) ? was : [...was, t]; list.add(t); break;
        case 3: want = was.filter(x => x !== t); list.remove(t); if (raw === null) want = null; break;
        case 4: want = was.includes(t) ? was.filter(x => x !== t) : [...was, t]; got = list.toggle(t); answer = !was.includes(t); break;
        case 5: { const on = !!rnd(2); got = list.toggle(t, on); answer = on; if (on === was.includes(t)) want = raw; else want = on ? [...was, t] : was.filter(x => x !== t); break; }
        case 6: { const u = pick(names); want = [...new Set([...was, t, u])]; list.add(t, u); break; }
        case 7: got = list.contains(t); answer = was.includes(t); want = raw; break;
      }
      const text = Array.isArray(want) ? want.join(' ') : want;
      if (got !== answer || e.getAttribute('class') !== text) return `round ${round}: ${JSON.stringify(raw)} with ${t} is ${JSON.stringify(e.getAttribute('class'))}, not ${JSON.stringify(text)}`;
      if (list.length !== tokens().length || list[0] !== tokens()[0] || [...list].join() !== tokens().join()) return `round ${round}: the list`;
    }
    return 'ok';
  }, 'ok');

  await same(page, 'what token lists refuse, and how they look', () => {
    const e = document.createElement('div'), list = e.classList, out = [], of = f => { try { out.push(String(f())); } catch (x) { out.push(x.name); } };
    e.className = 'a b';
    for (const t of ['', ' ', 'a b', 'a\t']) for (const m of ['add', 'remove', 'toggle', 'contains']) of(() => list[m](t));
    of(() => list.toggle('a b', false)); of(() => list.toggle('', true)); of(() => list.contains()); of(() => list.toggle()); of(() => list.add()); of(() => list.contains(undefined));
    of(() => list.contains(Symbol())); of(() => list.contains({toString: () => 'b'})); of(() => list.add(null)); of(() => e.className);
    for (const wrong of [{}, Object.create(list), DOMTokenList.prototype, null, [], e]) for (const m of ['contains', 'add', 'remove', 'toggle']) of(() => list[m].call(wrong, 'a'));
    const getter = Object.getOwnPropertyDescriptor(Element.prototype, 'classList').get;
    for (const wrong of [{}, null, document, document.createTextNode('')]) of(() => getter.call(wrong));
    of(() => list['1']); of(() => list['01']); of(() => '1' in list); of(() => list.nothing); list.mine = 5; of(() => list.mine); of(() => Object.keys(list)); of(() => list.constructor === DOMTokenList); of(() => list);
    of(() => Object.create(list).length);
    DOMTokenList.prototype.extra = function () { return this.contains('b') + this.length; }; of(() => list.extra()); delete DOMTokenList.prototype.extra;
    return out.join(' ');
  }, 'SyntaxError SyntaxError SyntaxError false InvalidCharacterError InvalidCharacterError InvalidCharacterError false InvalidCharacterError InvalidCharacterError InvalidCharacterError false InvalidCharacterError InvalidCharacterError InvalidCharacterError false ' +
    'InvalidCharacterError SyntaxError TypeError TypeError undefined false TypeError true undefined a b null ' + 'TypeError '.repeat(24) + 'TypeError '.repeat(4) + 'b undefined true undefined 5 0,1,2,mine true a b null TypeError 4');

  await same(page, 'who hears of a token', async () => {
    const out = [];
    customElements.define('x-heard', class extends HTMLElement { static observedAttributes = ['class', 'data-a-b']; attributeChangedCallback(...a) { out.push(a.slice(0, 3).join()); } });
    const e = document.body.appendChild(document.createElement('x-heard')), o = new MutationObserver(l => { for (const r of l) out.push(`${r.attributeName}:${r.oldValue}`); });
    o.observe(e, {attributes: true, attributeOldValue: true});
    e.classList.add('a'); e.classList.add('a'); e.classList.toggle('b'); e.classList.toggle('b', true); e.classList.remove('c'); e.classList.contains('a'); e.dataset.aB = 1; delete e.dataset.aB;
    await null; o.disconnect(); e.remove();
    const node = document.createAttribute('class'), d = document.createElement('div'); node.value = 'q'; d.setAttributeNode(node); d.classList.add('r'); out.push(node.value);
    // A page's own setAttribute is not asked.
    d.setAttribute = () => out.push('asked'); d.classList.toggle('s'); out.push(d.className);
    return out;
  }, [',a', 'a,a', 'a,a b', 'a b,a b', 'data-a-b,,1', 'data-a-b,1,', 'class:null', 'class:a', 'class:a', 'class:a b', 'data-a-b:null', 'data-a-b:1', 'q r', 'q r s'].map((x, i) => i < 4 ? 'class,' + x : x));

  await same(page, 'random datasets', () => {
    let seed = 3;
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n, pick = a => a[rnd(a.length)];
    const e = document.createElement('div'), data = e.dataset, keys = ['id', 'aB', 'a-B', 'a-b', 'AB', 'a', '', '-', '0', 'é', 'aÉ', 'toString', 'a--b', 'x-', 'a-9'];
    const attr = k => /-[a-z]/.test(k) ? null : 'data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    for (let round = 0; round < 3000; round++) {
      const k = pick(keys), n = attr(k), what = rnd(5), v = String(rnd(100));
      let threw = false;
      try { if (what === 0) data[k] = v; else if (what === 1 && n) e.setAttribute(n, v); else if (what === 2) delete data[k]; else if (what === 3 && n) e.removeAttribute(n); } catch (x) { threw = x.name; }
      if (what === 0 && !n && threw !== 'SyntaxError') return `round ${round}: ${k} was set`;
      if (what === 0 && n && !threw && e.getAttribute(n) !== v) return `round ${round}: ${n} is not ${v}`;
      const own = n && e.hasAttribute(n);
      if ((own ? e.getAttribute(n) : k === 'toString' ? Object.prototype.toString : undefined) !== data[k]) return `round ${round}: ${k}`;
      if (Object.hasOwn(data, k) !== !!own || k in data !== (!!own || k === 'toString')) return `round ${round}: has ${k}`;
      if (Object.keys(data).length !== e.attributes.length) return `round ${round}: keys`;
    }
    // Only an attribute without a namespace counts, and none with a capital letter. Chromium takes both.
    e.setAttributeNS('urn:x', 'data-only', '1');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'g'); svg.setAttribute('data-Id', '7');
    return [data.only, svg.dataset.id, svg.dataset.Id, data[Symbol.iterator]].map(String).join();
  }, reference ? '1,undefined,7,undefined' : 'undefined,undefined,undefined,undefined');

  await same(page, 'new contents', async () => {
    const out = [], log = (...a) => out.push(a.join(' ')), b = document.body;
    b.innerHTML = '<div id=h><p>1</p>t<!--c--><p>2</p></div>';
    const h = document.getElementById('h'), [first] = h.children, o = new MutationObserver(l => { for (const r of l) log(r.type, r.addedNodes.length, r.removedNodes.length, r.target.id || r.target.nodeName); });
    o.observe(b, {childList: true, subtree: true});
    h.innerHTML = '<b>1</b><i>2</i>'; first.append('x'); await null;
    log(first.parentNode, first.isConnected, h.innerHTML); h.innerHTML = ''; h.innerHTML = 'only text'; h.textContent = 'x'; h.replaceChildren(first, 'y'); await null; o.disconnect();
    log(h.innerHTML);
    // Focus, a range and the top layer.
    h.innerHTML = '<button>x</button><span>abc</span>'; h.firstChild.focus(); const r = document.createRange(); r.setStart(h.lastChild.firstChild, 2);
    h.innerHTML = '<u>1</u><u>2</u>'; log(document.activeElement.nodeName, r.startContainer.id, r.startOffset); r.detach();
    h.innerHTML = '<div popover>x</div><dialog>y</dialog>'; const [p, d] = h.children; p.showPopover(); d.showModal(); h.innerHTML = '<u>1</u>'; log(p.matches(':popover-open'), d.open, d.matches(':modal'));
    // Those that look at their contents.
    b.innerHTML = '<select id=s><option>1<option selected>2</select><textarea id=a>1</textarea><style id=c>#s{margin-left:3px}</style><picture id=g><img></picture>';
    const [s, a, c] = ['s', 'a', 'c'].map(i => document.getElementById(i));
    s.innerHTML = '<option>3<option>4'; log(s.value, s.selectedIndex); s.innerHTML = '<option>3<option selected>4'; log(s.value);
    a.innerHTML = 'two'; log(a.value); c.innerHTML = '#s{margin-left:7px}'; log(getComputedStyle(s).marginLeft); c.innerHTML = ''; log(getComputedStyle(s).marginLeft === '7px');
    // Checked radio buttons, scripts, custom elements and shadow trees.
    b.innerHTML = '<form id=h><input type=radio name=r checked id=q></form>'; const f = b.firstChild;
    f.innerHTML = '<div><input type=radio name=r checked id=q1><input type=radio name=r checked id=q2></div><script>window.ran = 1</' + 'script>'; log([...f.querySelectorAll(':checked')].map(x => x.id), window.ran);
    customElements.define('x-kid', class extends HTMLElement { connectedCallback() { log('in', this.id); } disconnectedCallback() { log('out', this.id); } });
    f.innerHTML = '<x-kid id=k1></x-kid><p><x-kid id=k2></x-kid></p>'; f.innerHTML = '<b>1</b>'; f.innerHTML = '';
    b.innerHTML = '<div id=h></div>'; const root = b.firstChild.attachShadow({mode: 'open'}); root.innerHTML = '<b>1</b>'; root.innerHTML = '<slot></slot>'; b.firstChild.innerHTML = '<i>1</i>'; b.firstChild.innerHTML = '<i>2</i>'; log(root.firstChild.assignedNodes().map(x => x.outerHTML));
    const t = document.createElement('template'); t.innerHTML = '<td>1</td>'; t.innerHTML = '<td>2</td>'; log(t.content.childNodes.length, t.childNodes.length, t.innerHTML, t.content.ownerDocument === document);
    const row = document.createElement('tr'); row.innerHTML = '<td>1'; row.innerHTML = '<td>2<td>3'; log(row.innerHTML);
    return out;
  }, ['childList 2 4 h', 'childList 1 0 P', ' false <b>1</b><i>2</i>', 'childList 0 2 h', 'childList 1 0 h', 'childList 1 1 h', 'childList 2 1 h', '<p>1x</p>y', 'BODY h 0', 'false true false', '3 0', '4', 'two', '7px', 'false', 'q2 ', 'in k1', 'in k2', 'out k1', 'out k2', '<i>2</i>', '1 0 <td>2</td> false', '<td>2</td><td>3</td>']);

  await page.setContent('<!doctype html><button id=a>x</button><div id=h><button id=b>x</button></div><button id=c>x</button>');
  await page.focus('#b');
  await page.evaluate(() => { document.getElementById('h').innerHTML = '<b>1</b><button id=d>x</button>'; });
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'd', 'Tab goes on from where the focus was');
  if (reference) await browser.close();
  console.log('small DOM calls: ok');
} finally { host?.kill('SIGKILL'); }
process.exit();
