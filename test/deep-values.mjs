// What a client without handles reads of a page's values: serializationOptions
// of Runtime.evaluate and callFunctionOn. Found with the stock WebDriver BiDi
// WPT. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fixtureOrigins, launchHost } from '../tools/webdriver/cdp.mjs';

const page = `<!doctype html><script>
  // A page can replace what a serializer written in it would use.
  Array.prototype.toJSON = Object.prototype.toJSON = String.prototype.toJSON = () => 'replaced';
  Map.prototype.forEach = Map.prototype.get = Date.prototype.toISOString = () => 'replaced';
  class Node {} class NodeList {}
</script><p id=p class="a b">one<br><!--c--></p><x-y mode=closed></x-y><x-y mode=open></x-y><script>
  for (const host of document.querySelectorAll('x-y')) host.attachShadow({ mode: host.getAttribute('mode') }).innerHTML = '<b>s</b>';
</script>`;
let other;
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/frames' ? `<!doctype html><iframe src="/in"></iframe><iframe src="${other}/in"></iframe>`
    : req.url === '/in' ? '<!doctype html><i>in</i>' : page);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address(), origin = `http://127.0.0.1:${port}`, native = process.env.KS_HOST;
other = `http://localhost:${port}`;
const host = await launchHost({ native: !!native, program: native || undefined, origins: fixtureOrigins([origin, other]) });
const cdp = await host.open(), windows = [];
cdp.listen(e => { if (e.method === 'Page.windowOpen') windows.push(e.params); });
const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }), { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
const send = (method, params) => cdp.send(method, params, sessionId);
await send('Page.enable');
await send('Runtime.enable');
const go = async path => {
  await send('Page.navigate', { url: origin + path });
  for (const end = Date.now() + 10000; ;) {
    if ((await send('Runtime.evaluate', { expression: `location.pathname === '${path}' && document.readyState === 'complete'`, returnByValue: true })).result.value === true) break;
    assert(Date.now() < end, 'load');
    await new Promise(done => setTimeout(done, 20));
  }
};
const options = (maxDepth, additionalParameters) => ({ serialization: 'deep', maxDepth, additionalParameters });
const evaluate = (expression, maxDepth, more, rest) => send('Runtime.evaluate', { expression, serializationOptions: options(maxDepth, more), ...rest });
const deep = async (...args) => {
  const { result, exceptionDetails } = await evaluate(...args);
  assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
  return result.deepSerializedValue;
};

try {
  await go('/page');
  const n = value => ({ type: 'number', value });
  for (const [expression, expected] of [
    ['undefined', { type: 'undefined' }], ['null', { type: 'null' }], ['-0', n('-0')], ['NaN', n('NaN')], ['-1/0', n('-Infinity')], ['1.5', n(1.5)], ['"a\\"\\n"', { type: 'string', value: 'a"\n' }],
    ['42n', { type: 'bigint', value: '42' }], ['true', { type: 'boolean', value: true }], ['Symbol("a")', { type: 'symbol' }], ['()=>{}', { type: 'function' }],
    ['[1,,[2]]', { type: 'array', value: [n(1), { type: 'undefined' }, { type: 'array' }] }], ['({ b: 1, 2: { a: 1 }, 1: "x" })', { type: 'object', value: [['1', { type: 'string', value: 'x' }], ['2', { type: 'object' }], ['b', n(1)]] }],
    ['/a\\/b/gi', { type: 'regexp', value: { pattern: 'a\\/b', flags: 'gi' } }], ['new Date(0)', { type: 'date', value: '1970-01-01T00:00:00.000Z' }],
    ['new Map([["a", 1], [[], new Set([1])]])', { type: 'map', value: [['a', n(1)], [{ type: 'array' }, { type: 'set' }]] }], ['new Set([1, {}])', { type: 'set', value: [n(1), { type: 'object' }] }],
    ['new WeakMap()', { type: 'weakmap' }], ['new WeakSet()', { type: 'weakset' }], ['(async function*(){})()', { type: 'generator' }], ['Promise.resolve(1)', { type: 'promise' }],
    ['new Proxy([], {})', { type: 'proxy' }], ['new Proxy(document.body, {})', { type: 'proxy' }], ['new Uint8Array(2)', { type: 'typedarray' }], ['new ArrayBuffer(2)', { type: 'arraybuffer' }],
    ['new TypeError("x")', { type: 'error' }], ['new DOMException("x")', { type: 'error' }],
    ['new URL("http://a.test/")', { type: 'object' }], ['location', { type: 'object' }], ['document.all', { type: 'object' }], ['document.implementation', { type: 'object' }], ['document.body.style', { type: 'object' }], ['document.body.dataset', { type: 'object' }], ['localStorage', { type: 'object' }],
    ['Object.create(HTMLElement.prototype)', { type: 'object', value: [] }], ['Object.create({ a: 1 })', { type: 'object', value: [] }],
    ['document.adoptedStyleSheets = [new CSSStyleSheet()], document.adoptedStyleSheets', { type: 'array', value: [{ type: 'object' }] }],
  ]) assert.deepEqual(await deep(expression, 1), expected, expression);
  assert.deepEqual(await deep('[[1]]', 0), { type: 'array' });
  assert.deepEqual(await deep('[[[1]]]'), { type: 'array', value: [{ type: 'array', value: [{ type: 'array', value: [n(1)] }] }] });
  // A value found twice is written once.
  assert.deepEqual(await deep('{ const a = [1], b = {}; [a, b, a, b, {}] }', 2), { type: 'array', value: [{ type: 'array', weakLocalObjectReference: 1, value: [n(1)] }, { type: 'object', weakLocalObjectReference: 2, value: [] }, { type: 'array', weakLocalObjectReference: 1 }, { type: 'object', weakLocalObjectReference: 2 }, { type: 'object', value: [] }] });
  assert.deepEqual(await deep('{ const a = []; a[0] = a; a }'), { type: 'array', weakLocalObjectReference: 1, value: [{ type: 'array', weakLocalObjectReference: 1 }] });

  // Nodes tell which document they are in, and how to find them there.
  const { frameTree: { frame } } = await send('Page.getFrameTree'), at = { frameId: frame.id, loaderId: frame.loaderId };
  const without = ({ backendNodeId, ...value }) => { assert(Number.isInteger(backendNodeId)); return value; };
  const p = await deep('p', 1);
  assert.deepEqual({ ...p, value: without(p.value) }, { type: 'node', value: { nodeType: 1, childNodeCount: 3, localName: 'p', namespaceURI: 'http://www.w3.org/1999/xhtml', attributes: { id: 'p', class: 'a b' }, shadowRoot: null, ...at } });
  const { object } = await send('DOM.resolveNode', { backendNodeId: p.value.backendNodeId });
  assert.equal((await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function() { return this === p }', returnByValue: true })).result.value, true);
  const { value: { children } } = await deep('p', 1, { maxNodeDepth: 1 });
  assert.deepEqual(children.map(c => [c.value.nodeType, c.value.nodeValue, c.value.localName]), [[3, 'one', undefined], [1, undefined, 'br'], [8, 'c', undefined]]);
  const attribute = await deep('p.attributes[0]');
  assert.deepEqual(without(attribute.value), { nodeType: 2, childNodeCount: 0, localName: 'id', namespaceURI: null, nodeValue: 'p', ...at });
  const list = await deep('document.querySelectorAll("p, br")', 1), live = await deep('document.getElementsByTagName("p")', 1);
  assert.deepEqual([list.type, list.value.map(v => v.value.localName), live.type, live.value.length], ['nodelist', ['p', 'br'], 'htmlcollection', 1]);
  assert.deepEqual([await deep('document.body.childNodes', 0), await deep('document.forms', 1)], [{ type: 'nodelist' }, { type: 'htmlcollection', value: [] }]);
  for (const [tree, counts] of [['none', [undefined, undefined]], ['open', [undefined, 1]], ['all', [1, 1]]]) {
    const { value } = await deep('document.querySelectorAll("x-y")', 1, { maxNodeDepth: 1, includeShadowTree: tree });
    assert.deepEqual(value.map(v => [v.value.shadowRoot.value.nodeType, v.value.shadowRoot.value.mode, v.value.shadowRoot.value.children?.length]), [[11, 'closed', counts[0]], [11, 'open', counts[1]]], tree);
  }

  // Awaited values, exceptions and functions.
  assert.deepEqual(await deep('Promise.resolve([1])', 1, undefined, { awaitPromise: true }), { type: 'array', value: [n(1)] });
  for (const [expression, rest, type] of [['throw [1]', {}, 'array'], ['Promise.reject([1])', { awaitPromise: true }, 'array'], ['throw { get a() { throw 1 } }', {}, 'object'], ['throw new Error("x")', {}, 'error']])
    assert.equal((await evaluate(expression, 1, undefined, rest)).exceptionDetails.exception.deepSerializedValue.type, type, expression);
  const called = await send('Runtime.callFunctionOn', { functionDeclaration: 'a => [a]', arguments: [{ value: 2 }], objectId: object.objectId, serializationOptions: options(1) });
  assert.deepEqual(called.result.deepSerializedValue, { type: 'array', value: [n(2)] });
  await assert.rejects(evaluate('({ get a() { throw 1 } })', 1), /couldn't be serialized/);
  await assert.rejects(evaluate('1', 1, { includeShadowTree: 'some' }), /Invalid serialization options/);
  assert.deepEqual(await deep('({ get a() { console.log("a getter"); return 1 } })', 1), { type: 'object', value: [['a', n(1)]] });
  // A structure deeper than the stack is an error, and the page goes on.
  let nested = await deep('{ let a = []; for (let i = 0; i < 99; i++) a = [a]; a }'), levels = 0;
  for (; nested; nested = nested.value[0]) levels++;
  assert.equal(levels, 100);
  await evaluate('{ let a = []; for (let i = 0; i < 100000; i++) a = [a]; a }').catch(() => {});
  assert.deepEqual(await deep('1'), n(1));

  // Windows are told by their frames, in this process or another.
  await go('/frames');
  const { frameTree } = await send('Page.getFrameTree'), [near, far] = frameTree.childFrames.map(c => c.frame);
  const win = (f, rest) => ({ type: 'window', ...rest, value: { context: f.id } });
  assert.deepEqual(await deep('[window, frames[0], frames[1]]', 1), { type: 'array', value: [win(frameTree.frame), win(near), win(far)] });
  assert.deepEqual(await deep('({ a: new Map([[frames[1], self]]) })'), { type: 'object', value: [['a', { type: 'map', value: [[win(far), win(frameTree.frame)]] }]] });
  const thrown = await evaluate('throw frames[1]');
  assert.deepEqual(thrown.exceptionDetails.exception.deepSerializedValue, win(far));
  const inner = await deep('frames[0].document.querySelector("i")');
  assert.deepEqual([inner.value.frameId, inner.value.loaderId], [near.id, near.loaderId]);
  const popup = await deep('open("/in")'), { targetInfos } = await cdp.send('Target.getTargets');
  assert(popup.value.context !== frameTree.frame.id && targetInfos.some(t => t.targetId === popup.value.context), JSON.stringify([popup, targetInfos]));
  console.log(`deep values: ok (${native ? 'native' : 'Node'})`);
} finally {
  cdp.close?.();
  await host.close();
  server.close();
}
