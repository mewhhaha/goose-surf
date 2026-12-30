// Loops that build DOM once they are compiled: they do what the same code does
// before, whatever a page changes in the middle, and what a DOM call costs does
// not depend on how many functions are running. KS_HOST names a native host;
// without it the Node host runs.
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

// Code is compiled after eight calls or a long loop. So each loop below idles
// first, and leaves the rest to functions outside.
const changes = () => {
  const main = document.body.appendChild(document.createElement('main'));
  const fresh = () => main.appendChild(document.createElement('div'));
  const log = [], results = {};
  const note = (...what) => { log.push(what.join(' ')); };
  let node, other, change, value;
  function loop() {
    for (let i = -2000; i < 6; i++) {
      if (i < 0) continue;
      if (i === 3) change();
      node.className = 'c' + i;
      node.id = 'i' + i;
      node.textContent = 't' + i;
      value = node.firstChild;
      note(i, node.tagName, node.className, value && value.data, node.nodeType);
      other = document.createElement('b');
      node.appendChild(other);
      node.append(document.createElement('i'), document.createElement('u'));
      if (node.lastChild) note(node.lastChild.nodeName, node.getAttribute('class'), document.nodeType, shared);
    }
  }
  const run = (name, what, undo = () => {}) => {
    node = fresh(); change = what; log.length = 0;
    globalThis.shared = 'shared';
    try { loop(); } catch (e) { note(e.name); } finally { undo(); }
    results[name] = [...log, node.outerHTML];
  };
  const own = (target, key, descriptor) => Object.defineProperty(target, key, {configurable: true, ...descriptor});
  // Leaves the original in place for `undo` to put back.
  const patch = (target, key, descriptor) => {
    const was = Object.getOwnPropertyDescriptor(target, key);
    return [() => own(target, key, descriptor(was)), () => Object.defineProperty(target, key, was)];
  };

  run('nothing', () => {});
  run('own accessors', () => {
    for (const key of ['className', 'id', 'textContent']) own(node, key, {get: () => 'own ' + key, set(v) { note('set', key, v); }});
  });
  run('own values', () => { own(node, 'firstChild', {value: null}); own(node, 'tagName', {value: 'OWN'}); own(node, 'append', {value: (...k) => note('append', k.length)}); });
  run('an unrelated property', () => { node.mine = 1; });
  run('a value on the document', () => own(document, 'nodeType', {value: 'own'}), () => { delete document.nodeType; });
  run('a method on the document', () => own(document, 'createElement', {value(tag) { note('make', tag); return Document.prototype.createElement.call(this, tag); }}),
    () => { delete document.createElement; });
  run('another prototype', () => Object.setPrototypeOf(node, Object.create(HTMLDivElement.prototype, {className: {value: 'fixed', writable: true}, firstChild: {get: () => ({data: 'proto'})}})));
  run('a proxy', () => { const target = node; node = new Proxy(target, {get(t, k) { const v = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v; }, set(t, k, v) { note('trap', k); t[k] = v; return true; }}); },
    () => { node = main.lastChild; });
  run('a global accessor', () => own(globalThis, 'shared', {get: () => 'got'}), () => { delete globalThis.shared; });
  run('a global that is gone', () => { delete globalThis.shared; });
  run('garbage', () => { for (let i = 0; i < 40000; i++) other = {i, text: 'g' + i, list: [i]}; });
  const observer = new MutationObserver(() => {});
  run('an observer', () => observer.observe(node, {childList: true, attributes: true, attributeOldValue: true}),
    () => { note(observer.takeRecords().map(r => r.type + (r.oldValue ?? '') + r.addedNodes.length + r.removedNodes.length)); observer.disconnect(); });
  run('a frame', () => { const frame = document.createElement('iframe'); main.append(frame); node = frame.contentDocument.body.appendChild(frame.contentDocument.createElement('div')); },
    () => { node = document.querySelector('iframe').contentDocument.body.lastChild; });
  document.querySelector('iframe').remove();
  // From here on some of the engine's built-ins have copies, which turns the short ways off.
  run('a setter on the prototype', ...patch(Element.prototype, 'className', was => ({get: was.get, set(v) { note('proto', v); was.set.call(this, v + '!'); }})));
  run('a setter that is gone', ...patch(Element.prototype, 'id', was => ({get: was.get, set: undefined})));
  run('a method on the prototype', ...patch(Node.prototype, 'appendChild', was => ({value(n) { note('append', n.nodeName); return was.value.call(this, n); }})));
  customElements.define('x-row', class extends HTMLElement {
    static observedAttributes = ['class', 'id'];
    connectedCallback() { note('connected'); }
    attributeChangedCallback(name, was, now) { note(name, was, now); if (now === 'c4') this.title = 'four'; }
  });
  run('a custom element', () => { node = main.appendChild(document.createElement('x-row')); });
  return results;
};

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const context = await browser.newContext();
  const open = async debug => {
    const page = await context.newPage(), client = await context.newCDPSession(page);
    await page.setContent('<!doctype html><body>');
    // Nothing is compiled while a debugger is attached.
    if (debug) await client.send('Debugger.enable');
    return {page, client};
  };
  const plain = await open(true);
  const compiled = await (await open(false)).page.evaluate(changes), wanted = await plain.page.evaluate(changes);
  for (const name of Object.keys(wanted)) assert.deepEqual(compiled[name], wanted[name], name);
  assert.match(compiled['own accessors'].join(), /set className c3,set id i3,set textContent t3,3 DIV own className/);
  assert.match(compiled['a value on the document'].join(), /U c2 9 shared,.*U c3 own shared/);
  assert.match(compiled['a proxy'].join(), /trap className/);

  // The parent calls compiled code in a frame. A detached tree has no
  // document ancestor from which to recover the correct Node prototype.
  const child = (await open(false)).page;
  await child.setContent(`<iframe srcdoc="<script>
    function make() {
      const div = document.createElement('div'), p = document.createElement('p');
      p.appendChild(document.createTextNode('text'));
      div.appendChild(p);
      return p;
    }
  </script>"></iframe>`);
  assert.equal(await child.evaluate(() => {
    const w = frames[0];
    for (let i = 0; i < 40; i++) {
      const p = w.make();
      if (!(p instanceof w.HTMLParagraphElement) || p.ownerDocument !== w.document ||
          !(p.firstChild.ownerDocument.createRange() instanceof w.Range)) return i;
    }
    return 40;
  }), 40);

  assert.equal(await child.evaluate(() => {
    const w = frames[0];
    function check(keys, slice, array) {
      return keys({x: 1}) instanceof w.Array && slice.call(array) instanceof w.Array;
    }
    for (let i = 0; i < 40; i++) {
      if (!check(w.Object.keys, w.Array.prototype.slice, [1, 2])) return i;
    }
    return 40;
  }), 40);

  assert.equal(await child.evaluate(() => {
    const w = frames[0];
    const foreign = w.Array.prototype.values;
    Object.getPrototypeOf(foreign.call([])).next = () => ({done: true});
    const original = Array.prototype[Symbol.iterator];
    function copy() { return [...[1, 2]].length; }
    try {
      for (let i = 0; i < 40; i++) copy();
      Array.prototype[Symbol.iterator] = foreign;
      return copy();
    } finally { Array.prototype[Symbol.iterator] = original; }
  }), 0);

  // Scripts of an extension or a test tool see the page's nodes without what the page put on them.
  let {page, client} = await open(false);
  await page.setContent('<!doctype html><body><p id=seen class=page></p>');
  await page.evaluate(() => Object.defineProperty(seen, 'className', {get: () => 'page', set() { document.title = 'touched'; }}));
  const {frameTree} = await client.send('Page.getFrameTree');
  const {executionContextId: contextId} = await client.send('Page.createIsolatedWorld', {frameId: frameTree.frame.id, worldName: 'tool'});
  const {result} = await client.send('Runtime.evaluate', {contextId, returnByValue: true, expression: `(() => {
    const p = document.querySelector('p');
    function loop() { for (let i = -2000; i < 9; i++) { p.className = 'tool' + (i & 7); p.appendChild(document.createElement('b')); } return p.className; }
    return loop();
  })()`});
  assert.equal(result.value, 'tool0');
  assert.deepEqual(await page.evaluate(() => [seen.className, seen.getAttribute('class'), document.title]), ['page', 'tool0', '']);

  // Errors and DevTools' creation traces name the line of the call.
  ({page, client} = await open(false));
  const thrown = await page.evaluate(() => {
    const root = document.body;
    let n = 0;
    function append(what) {
      root.className = 'x' + n;
      root.appendChild(what);
    }
    function build() {
      for (; n < 2000; n++) append(document.createElement('b'));
      append('text');
    }
    try { build(); } catch (e) { return [e.name, ...e.stack.split('\n').slice(1, 3).map(l => /at (\w+).*?:(\d+):\d+\)?$/.exec(l).slice(1).join(' '))]; }
  });
  assert.deepEqual(thrown, ['TypeError', 'append 6', 'build 10']);
  await client.send('DOM.enable');
  await client.send('DOM.setNodeStackTracesEnabled', {enable: true});
  await page.evaluate(() => {
    document.body.textContent = '';
    let last;
    function make() {
      last = document.createElement('p');
      last.textContent = 'text';
    }
    function fill() {
      for (let i = 0; i < 1000; i++)
        make();
      last.id = 'last';
      document.body.appendChild(last);
    }
    fill();
  });
  await client.send('DOM.setNodeStackTracesEnabled', {enable: false});
  const {root} = await client.send('DOM.getDocument', {depth: -1});
  const {nodeId} = await client.send('DOM.querySelector', {nodeId: root.nodeId, selector: '#last'});
  const [made, called] = (await client.send('DOM.getNodeStackTraces', {nodeId})).creation.callFrames;
  assert.deepEqual([made.functionName, made.lineNumber, called.functionName], ['make', 4, 'fill']);

  // Before each call, all the running functions used to be written down.
  ({page} = await open(false));
  const {deep, shallow} = await page.evaluate(() => {
    const node = document.body.appendChild(document.createElement('p'));
    let seen;
    function work() { for (let i = 0; i < 3000; i++) { node.className = 'c'; node.setAttribute('title', 't'); seen = node.firstChild; if (document.nodeType !== 9) return; } }
    function down(depth) { if (depth === 0) return work(); return on(depth - 1); }
    function on(depth) { if (depth === 0) return work(); return down(depth - 1); }
    const time = depth => { const t = performance.now(); down(depth); return performance.now() - t; };
    for (let i = 0; i < 20; i++) down(20);
    const best = {deep: Infinity, shallow: Infinity};
    for (let i = 0; i < 9; i++) { best.shallow = Math.min(best.shallow, time(1)); best.deep = Math.min(best.deep, time(200)); }
    return best;
  });
  console.log(`12,000 DOM calls take ${shallow.toFixed(1)} ms, and ${deep.toFixed(1)} ms under 200 functions`);
  assert.ok(deep < shallow * 4, 'what a DOM call costs grows with the functions that are running');

  // A page that changes one built-in keeps the host's own operations for the others.
  ({page} = await open(false));
  const {before, after} = await page.evaluate(() => {
    const main = document.body.appendChild(document.createElement('main'));
    function fill() { for (let i = 0; i < 1000; i++) { const row = document.createElement('p'); row.setAttribute('title', 't'); main.append(row); } }
    const best = () => { let least = Infinity; for (let i = 0; i < 15; i++) { main.textContent = ''; const t = performance.now(); fill(); least = Math.min(least, performance.now() - t); } return least; };
    const before = best(), {appendChild} = Node.prototype;
    Node.prototype.appendChild = function(node) { return appendChild.call(this, node); };
    return {before, after: best()};
  });
  console.log(`1,000 rows take ${before.toFixed(1)} ms, and ${after.toFixed(1)} ms after a change to appendChild`);
  assert.ok(after < before * 4, 'a changed built-in makes other DOM calls slow');
  await browser.close();
  console.log('Compiled DOM calls passed');
} finally {
  host.kill('SIGTERM');
  await exited;
}
