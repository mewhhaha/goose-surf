// What layout knows of a computed style is read without running JavaScript. It
// must be what the JavaScript says, which still answers for a property's
// descriptor. KS_HOST names a native host; without it the Node host runs.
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

const html = `<!doctype html><style>
.a{display:flex;visibility:hidden;cursor:pointer}.b{display:inline grid;cursor:url(x.png),move;content:"x"}.c{display:none}
.d::before{content:"q" attr(id);display:block}.e{display:block ruby;pointer-events:none;opacity:.5}
.f{display:run-in;width:50%;height:calc(10% + 3px)}.g{position:absolute;display:inline-block;margin:5%}.h{display:math}
.i{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}.j{all:unset}.k::after{content:none}
.l::before{color:red}.m{visibility:collapse;content:url(a.png)}.n{display:contents;float:left}.o{container-type:inline-size}
.p{display:list-item;cursor:unset;visibility:inherit;zoom:2}@container (min-width:10px){.q{display:grid;z-index:4}}</style><body><main></main>`;
// Styles and trees that change at random.
const atRandom = () => {
  let seed = 7;
  const any = n => (seed = seed * 16807 % 2147483647) % n, one = l => l[any(l.length)];
  const main = document.querySelector('main'), nodes = [main], wrong = [];
  const tags = ['div', 'span', 'button', 'input', 'select', 'svg', 'math', 'table', 'td', 'li', 'x-y', 'details', 'ruby', 'rt', 'textarea', 'dialog'];
  const spaces = {svg: 'http://www.w3.org/2000/svg', math: 'http://www.w3.org/1998/Math/MathML'};
  const texts = ['display:none', 'DISPLAY:inline flex', 'width:20%', 'visibility:hidden', 'display:math', 'cursor:help', '--display:1',
    'height:calc-size(auto,size + 3px)', 'width:7px;pointer-events:none', ''];
  const names = ['display', 'visibility', 'cursor', 'content', 'pointerEvents', 'pointer-events', 'opacity', 'position', 'width', 'height', 'overflowX',
    'zIndex', 'fontSize', 'whiteSpace', 'float', 'userSelect', 'direction', 'inlineSize', 'textAlign', 'webkitBoxOrient', 'Display', 'nope'];
  for (let step = 0; step < 900; step++) {
    const e = one(nodes), what = any(9);
    if (what < 3) { const t = one(tags); nodes.push(one(nodes).appendChild(document.createElementNS(spaces[t] || 'http://www.w3.org/1999/xhtml', t))); }
    else if (what < 5) e.setAttribute('class', one([...'abcdefghijklmnopq']) + ' ' + one([...'abcdefghijklmnopq']));
    else if (what === 5) e.setAttribute('style', one(texts));
    else if (what === 6 && e !== main) any(2) ? e.remove() : e.contains(main) || main.prepend(e);
    else if (what === 7) e.toggleAttribute('hidden');
    else if (what === 8 && e.localName === 'div' && !e.shadowRoot) {
      e.attachShadow({mode: 'open'}).innerHTML = '<style>:host{display:flex}u{cursor:help}</style><u><slot name=z></slot></u>';
      nodes.push(e.shadowRoot.querySelector('u'));
    }
    for (let i = 0; i < 4; i++) {
      const n = one(nodes), pseudo = one([undefined, null, '', '::before', ':after', '::BEFORE', 'before']);
      const style = getComputedStyle(n, pseudo), name = one(names), read = style[name], said = Object.getOwnPropertyDescriptor(style, name)?.value;
      if (read !== said) wrong.push(`step ${step}: ${name} of ${n.localName} ${pseudo} is ${read}, not ${said}`);
      const css = name.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
      if (style.getPropertyValue(name) !== (name === css || name === 'Display' ? getComputedStyle(n, pseudo)[name.toLowerCase()] ?? '' : '')) wrong.push(`step ${step}: getPropertyValue of ${name}`);
    }
  }
  main.replaceWith(document.createElement('main'));
  return wrong.slice(0, 5);
};
const edges = () => {
  const say = f => { try { return f(); } catch (e) { return `${e.name}: ${e.message}`; } }, out = {};
  const main = document.querySelector('main'), p = main.appendChild(document.createElement('p')), style = getComputedStyle(p);
  for (let i = 0; i < 2; i++) out.first = [style.display, style.visibility, style.getPropertyValue('display'), style.getPropertyValue('DISPLAY')];
  p.style.display = 'none';
  out.live = [style.display, style.visibility];
  p.remove();
  out.gone = [style.display, style.length, getComputedStyle(p, '::before').content];
  main.append(p);
  p.removeAttribute('style');
  out.back = [style.display, style.length > 100, getComputedStyle(p, '::before').content, getComputedStyle(p, '::before').display];
  const fresh = getComputedStyle(p);
  out.kind = [fresh instanceof CSSStyleDeclaration, String(fresh), Object.getOwnPropertySymbols(fresh).length, 'display' in fresh, Object.keys(fresh).includes('display')];
  out.set = [say(() => { fresh.display = 'flex'; }), say(() => fresh.setProperty('cursor', 'help')), fresh.display];
  out.wrong = [say(() => getComputedStyle.call({}, p)), say(() => getComputedStyle({})), say(() => getComputedStyle(document)),
    say(() => CSSStyleDeclaration.prototype.getPropertyValue.call({}, 'display')), say(() => fresh.getPropertyValue()),
    say(() => Object.create(fresh).display), getComputedStyle.call(null, p).display];
  // An animation has to start before anything is read.
  const fading = main.appendChild(document.createElement('p')), fades = getComputedStyle(fading);
  fading.style.cssText = 'opacity:1;transition:opacity 100s';
  out.started = [fades.opacity];
  fading.style.opacity = '0';
  out.started.push(fades.opacity, fading.getAnimations().length);
  const other = document.implementation.createHTMLDocument('').body;
  out.other = getComputedStyle(other).display;
  const frame = main.appendChild(document.createElement('iframe')), far = frame.contentDocument.body;
  far.style.cursor = 'help';
  out.frame = [getComputedStyle(far).cursor, frame.contentWindow.getComputedStyle(p).visibility,
    frame.contentWindow.getComputedStyle(p) instanceof frame.contentWindow.CSSStyleDeclaration, fresh.visibility];
  frame.remove();
  // What a page puts on the prototype comes first.
  Object.defineProperty(CSSStyleDeclaration.prototype, 'visibility', {get() { return 'mine'; }, configurable: true});
  out.mine = [fresh.visibility, fresh.getPropertyValue('visibility'), getComputedStyle(p).visibility];
  delete CSSStyleDeclaration.prototype.visibility;
  const kept = CSSStyleDeclaration.prototype.getPropertyValue;
  CSSStyleDeclaration.prototype.getPropertyValue = function (name) { return 'my ' + kept.call(this, name); };
  out.replaced = [fresh.getPropertyValue('visibility'), fresh.visibility];
  CSSStyleDeclaration.prototype.getPropertyValue = kept;
  main.textContent = '';
  return out;
};
const readOnly = "NoModificationAllowedError: Failed to execute 'setProperty' on 'CSSStyleDeclaration': These styles are computed, and therefore the ";
const want = {
  first: ['block', 'visible', 'block', 'block'], live: ['none', 'visible'], gone: ['', 0, ''], back: ['block', true, 'none', 'inline'],
  kind: [true, '[object CSSStyleProperties]', 0, true, true],
  set: [readOnly + "'display' property is read-only.", readOnly + "'cursor' property is read-only.", 'block'],
  wrong: ['TypeError: Illegal invocation', ...Array(2).fill("TypeError: Failed to execute 'getComputedStyle' on 'Window': parameter 1 is not of type 'Element'."),
    'TypeError: Illegal invocation', "TypeError: Failed to execute 'getPropertyValue' on 'CSSStyleDeclaration': 1 argument required, but only 0 present.", 'block', 'block'],
  started: ['1', '1', 1], other: '', frame: ['help', 'visible', true, 'visible'], mine: ['mine', 'visible', 'mine'], replaced: ['my visible', 'visible'],
};
const loop = () => {
  document.querySelector('main').innerHTML = '<p><b>x</b></p>'.repeat(200);
  const all = [...document.querySelectorAll('main *')], times = [Infinity, Infinity];
  for (let i = 0; i < 7; i++) {
    [style => style.display + style.visibility + style.pointerEvents,
      style => ['display', 'visibility', 'pointerEvents'].map(k => Object.getOwnPropertyDescriptor(style, k).value).join('')].forEach((read, at) => {
      document.body.append('');
      const from = performance.now();
      for (const e of all) read(getComputedStyle(e));
      times[at] = Math.min(times[at], performance.now() - from);
    });
  }
  return times;
};

try {
  let output = '';
  const url = await new Promise((done, fail) => {
    host.stdout.setEncoding('utf8').on('data', s => { output += s; const m = /ws:\/\/\S+(?=\s)/.exec(output); if (m) done(m[0]); });
    host.once('exit', code => fail(new Error('the host left with ' + code)));
  });
  const browser = await chromium.connectOverCDP(url), page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
  await page.setContent(html);
  const frameId = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
  const contextId = (await cdp.send('Page.createIsolatedWorld', {frameId, worldName: 'tool'})).executionContextId;
  const run = async (f, contextId) => {
    const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression: `(${f})()`, contextId, returnByValue: true});
    assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
    return result.value;
  };
  const [read, said] = await run(loop), times = `${read.toFixed(1)} ms to read, ${said.toFixed(1)} from the JavaScript`;
  console.log(times);
  assert.ok(read < 0.4 * said, times);
  for (const id of [undefined, contextId]) {
    assert.deepEqual(await run(edges, id), want);
    assert.deepEqual(await run(atRandom, id), []);
  }
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
}
