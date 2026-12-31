// Scripts of isolated worlds, where automation tools run, read nodes as fast as
// the page does, and still see their own properties and none of the page's.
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

const setup = () => {
  document.body.innerHTML = '<form id="f"><input name="title"><input name="id"></form><p id="p" title="t">x</p><svg id="s"></svg>';
  for (const k of ['id', 'title', 'parentElement', 'mine']) Object.defineProperty(p, k, {value: 'page'});
  document.mine = 'page';
  return [p.id, p.parentElement, p.title, p.mine, document.mine].join();
};
const look = again => {
  const p = document.querySelector('p'), s = document.querySelector('svg'), f = document.querySelector('form'), out = [];
  // One place in the code meets every kind of node, twice.
  for (let i = 0; i < 2; i++) {
    for (const n of [p, s, f, document.body, p.firstChild, document]) {
      out.push([n.nodeType, n.nodeName, n.tagName, n.parentElement?.localName, n.mine, typeof n.getAttribute, typeof n.viewBox].join());
    }
    out.push(p.id, p.title, s.id);
  }
  // The fields of a form come before what it inherits.
  out.push(f.title.name, f.id.name, f.localName);
  if (again) out.push(p.note, document.note, p.localName);
  else {
    p.note = 'isolated';
    document.note = 'isolated';
    Object.defineProperty(p, 'localName', {value: 'own', configurable: true});
    out.push(p.note, document.note, p.localName, s.note);
    delete p.localName;
    out.push(p.localName);
    // What the world adds or replaces further up counts from then on.
    const title = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'title');
    Object.defineProperty(HTMLElement.prototype, 'title', {get() { return 'world'; }, configurable: true});
    HTMLElement.prototype.added = 1;
    out.push(p.title, p.added, s.added);
    Object.defineProperty(HTMLElement.prototype, 'title', title);
    delete HTMLElement.prototype.added;
    out.push(p.title, p.added);
  }
  return out;
};
// What every node inherits from the end of its chain of prototypes.
const loop = () => {
  document.body.innerHTML = '<button></button>'.repeat(500);
  const all = [...document.body.children];
  let count = 0, best = Infinity;
  for (let i = 0; i < 9; i++) {
    const from = performance.now();
    for (let k = 0; k < 40; k++) for (const e of all) count += e.ELEMENT_NODE + e.ELEMENT_NODE + e.ELEMENT_NODE + e.ELEMENT_NODE;
    best = Math.min(best, performance.now() - from);
  }
  return [count, best];
};
// The members of the window take the world's own global object for the page's window, and nothing else.
const receivers = async () => {
  const out = {};
  const attempt = async f => { try { return await f(); } catch (e) { return e.name; } };
  const plain = {}, heir = Object.create(self), forged = Object.create(Object.getPrototypeOf(self));
  Object.defineProperty(forged, 'globalThis', {value: forged});
  for (const k of ['indexedDB', 'localStorage', 'caches', 'crypto', 'navigator', 'cookieStore', 'performance']) {
    let from = self;
    while (!Object.hasOwn(from, k)) from = Object.getPrototypeOf(from);
    const {get} = Object.getOwnPropertyDescriptor(from, k), bare = (0, eval)(k);
    const read = [];
    for (const w of [self, window, globalThis]) read.push(await attempt(() => typeof w[k] === 'object' && w[k] === bare));
    // Any Window prototype heir still passes for performance.
    for (const w of k === 'performance' ? [plain] : [plain, heir, forged]) read.push(await attempt(() => typeof get.call(w)));
    out[k] = read.join();
  }
  const calls = {fetch: ['data:,x'], scrollTo: [0, 0], scroll: [0, 0], scrollBy: [0, 0], matchMedia: ['all'], btoa: ['x'], addEventListener: ['x', () => {}]};
  for (const [k, args] of Object.entries(calls)) {
    const called = [];
    for (const w of [self, window, globalThis]) called.push(await attempt(async () => (await w[k](...args), 'ok')));
    for (const w of [plain, heir, forged]) called.push(await attempt(async () => (await self[k].apply(w, args), 'ok')));
    out[k] = called.join();
  }
  return out;
};

try {
  let output = '';
  const url = await new Promise((done, fail) => {
    host.stdout.setEncoding('utf8').on('data', s => { output += s; const m = /ws:\/\/\S+(?=\s)/.exec(output); if (m) done(m[0]); });
    host.once('exit', code => fail(new Error('the host left with ' + code)));
  });
  const browser = await chromium.connectOverCDP(url), page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
  const frame = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
  const world = async worldName => (await cdp.send('Page.createIsolatedWorld', {frameId: frame, worldName})).executionContextId;
  const run = async (contextId, f, ...args) => {
    const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression: `(${f})(...${JSON.stringify(args)})`, contextId, returnByValue: true, awaitPromise: true});
    assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
    return result.value;
  };
  const one = await world('one'), two = await world('two');

  const inPage = [], isolated = [];
  for (let i = 0; i < 3; i++) {
    for (const [list, id] of [[inPage, undefined], [isolated, one]]) {
      const [count, time] = await run(id, loop);
      assert.equal(count, 720000);
      list.push(time);
    }
  }
  const times = `${Math.min(...isolated).toFixed(2)} ms in an isolated world, ${Math.min(...inPage).toFixed(2)} in the page`;
  console.log(times);
  assert.ok(Math.min(...isolated) < 2.8 * Math.min(...inPage), times);

  assert.equal(await run(undefined, setup), 'page,page,page,page,page');
  const nodes = ['1,P,P,body,,function,undefined', '1,svg,svg,body,,function,object', '1,FORM,FORM,body,,function,undefined',
    '1,BODY,BODY,html,,function,undefined', '3,#text,,p,,undefined,undefined', '9,#document,,,,undefined,undefined', 'p', 't', 's'];
  const fields = ['title', 'id', 'form'];
  assert.deepEqual(await run(one, look, false),
    [...nodes, ...nodes, ...fields, 'isolated', 'isolated', 'own', null, 'p', 'world', 1, null, 't', null]);
  assert.deepEqual(await run(one, look, true), [...nodes, ...nodes, ...fields, 'isolated', 'isolated', 'p']);
  assert.deepEqual(await run(two, look, true), [...nodes, ...nodes, ...fields, null, null, 'p']);

  const refused = ',TypeError,TypeError,TypeError';
  const expected = Object.fromEntries([
    ...['indexedDB', 'localStorage', 'caches', 'crypto', 'navigator', 'cookieStore'].map(k => [k, 'true,true,true' + refused]),
    ['performance', 'true,true,true,TypeError'],
    ...['fetch', 'scrollTo', 'scroll', 'scrollBy', 'matchMedia', 'btoa', 'addEventListener'].map(k => [k, 'ok,ok,ok' + refused]),
  ]);
  for (const id of [undefined, one, two]) assert.deepEqual(await run(id, receivers), expected);
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
}
