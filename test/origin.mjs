import assert from 'node:assert/strict';

// Run identical probes in a document and a dedicated worker.
function comparisons() {
  const failures = [];
  const check = (condition, name) => { if (!condition) failures.push(name); };
  const rejects = (fn, name) => {
    try { fn(); } catch (e) { if (e instanceof TypeError) return; }
    failures.push(name);
  };
  const proto = Origin.prototype;
  const global = Object.getOwnPropertyDescriptor(self, 'Origin');
  check(!global.enumerable && global.configurable && global.writable, 'global descriptor');
  const tag = Object.getOwnPropertyDescriptor(proto, Symbol.toStringTag);
  check(tag.configurable && !tag.writable && !tag.enumerable && tag.value === 'Origin', 'tag descriptor');
  const desc = Object.getOwnPropertyDescriptor(proto, 'opaque');
  check(Origin.name === 'Origin' && Origin.length === 0 && !('parse' in Origin), 'interface');
  check(Object.getPrototypeOf(proto) === Object.prototype && proto.constructor === Origin, 'prototype');
  check(desc.enumerable && desc.configurable && !desc.set && desc.get.length === 0, 'getter');
  check(Object.prototype.toString.call(new Origin()) === '[object Origin]', 'tag');
  rejects(() => Origin(), 'constructor');
  for (const [object, name] of [[Origin,'from'], [proto,'isSameOrigin'], [proto,'isSameSite']]) {
    const d = Object.getOwnPropertyDescriptor(object, name);
    check(d.configurable && d.writable && d.enumerable && d.value.name === name && d.value.length === 1, name);
    rejects(() => d.value.call(new Origin()), 'missing argument ' + name);
    rejects(() => new d.value(), 'new ' + name);
  }
  const a = new Origin(), b = new Origin(), copy = Origin.from(a);
  check(a.opaque && a !== copy && a.isSameOrigin(copy) && copy.isSameSite(a), 'opaque copy');
  check(!a.isSameOrigin(b) && !a.isSameSite(b), 'opaque identity');
  for (const invalid of [undefined, null, {}, Object.create(proto), new Proxy(a, {})]) {
    rejects(() => desc.get.call(invalid), 'getter receiver');
    rejects(() => proto.isSameSite.call(invalid, a), 'site receiver');
    rejects(() => proto.isSameOrigin.call(invalid, a), 'origin receiver');
    rejects(() => a.isSameOrigin(invalid), 'origin argument');
    rejects(() => a.isSameSite(invalid), 'site argument');
    rejects(() => Origin.from(invalid), 'from argument');
  }
  for (const value of ['null', '/relative', 'https://[', new String('http://a'), location,
      'http://x:65536', new Proxy(new URL(location.href), {}),
      {toString() { return 'https://example.com'; }}, new MessageEvent('message', {origin: self.origin})])
    rejects(() => Origin.from(value), 'invalid conversion');
  const url = new URL('https://user:pass@EXAMPLE.com:443/path');
  Object.defineProperty(url, 'origin', {value:'https://fake.example'});
  const before = Origin.from(url);
  url.port = '8443';
  check(before.isSameOrigin(Origin.from('https://example.com')) &&
    !before.isSameOrigin(Origin.from(url)) && before.isSameSite(Origin.from(url)), 'URL snapshot');
  const data = new URL('data:,opaque');
  check(!Origin.from(data).isSameOrigin(Origin.from(data)), 'fresh opaque URL');
  const expected = Origin.from(location.origin);
  if (typeof WorkerLocation !== 'undefined')
    Object.defineProperty(WorkerLocation.prototype, 'origin', {value:'https://spoof.invalid'});
  const here = Origin.from(self);
  check(!here.opaque && here.isSameOrigin(expected), 'global');
  for (const [left, right, sameOrigin, sameSite] of [
    ['https://example.com:0', 'https://example.com', false, true],
    ['ws://a.example', 'http://a.example', false, false],
    ['https://bücher.example', 'https://xn--bcher-kva.example', true, true],
    ['https://a.city.kawasaki.jp', 'https://b.city.kawasaki.jp', false, true],
    ['http://a.localhost', 'http://b.localhost', false, false],
    ['https://a.com', 'blob:https://a.com/uuid', true, true],
    ['https://a.com', 'http://a.com', false, false],
    ['https://a.co.uk', 'https://b.co.uk', false, false],
    ['https://a.example.co.uk', 'https://b.example.co.uk:8443', false, true],
    ['https://a.github.io', 'https://b.github.io', false, false],
    ['https://x.a.ck', 'https://y.a.ck', false, false],
    ['https://x.www.ck', 'https://y.www.ck', false, true],
    ['https://a.公司.cn', 'https://b.公司.cn', false, false],
    ['https://a.example.org.', 'https://b.example.org', false, false],
    ['http://localhost:80', 'http://localhost:81', false, true],
    ['http://localhost', 'http://127.0.0.1', false, false],
    ['http://127.1', 'http://127.0.0.1', true, true],
    ['http://127.0.0.1', 'http://10.0.0.1', false, false],
    ['http://[::1]', 'http://[0:0::1]:8000', false, true],
    ['http://[::1]', 'http://[::2]', false, false],
  ]) {
    const x = Origin.from(left), y = Origin.from(right);
    check(x.isSameOrigin(y) === sameOrigin && x.isSameSite(y) === sameSite, left + ' vs ' + right);
  }
  return failures;
}

export async function originComparisons({page}, base) {
  await page.goto(base + '/local-worker/');
  assert.deepEqual(await page.evaluate(comparisons), [], 'window');
  const source = 'postMessage((' + comparisons + ')())';
  const worker = await page.evaluate(async script => {
    const url = URL.createObjectURL(new Blob([script], {type:'text/javascript'}));
    const worker = new Worker(url);
    try {
      return await new Promise((resolve, reject) => {
        worker.onmessage = e => resolve(e.data);
        worker.onerror = e => reject(Error(e.message));
      });
    } finally { worker.terminate(); URL.revokeObjectURL(url); }
  }, source);
  assert.deepEqual(worker, [], 'worker');
}

export async function originSources({page}, base) {
  await page.goto(base + '/local-worker/');
  const checks = await page.evaluate(async () => {
    const here = Origin.from(window);
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const child = frame.contentWindow;
    const foreign = new child.Origin();
    const anchor = child.document.createElement('a');
    anchor.href = './path';
    const sent = new Promise(resolve => addEventListener('message', resolve, {once:true}));
    postMessage(1, '*');
    const event = await sent;
    Object.defineProperty(event, 'origin', {value:'https://spoof.invalid'});
    const sentHere = here.isSameOrigin(Origin.from(event));
    // Reinitialization is ignored during dispatch, including listener microtasks.
    await new Promise(resolve => setTimeout(resolve, 0));
    event.initMessageEvent('message', false, false, 1, self.origin);
    let rejected = false;
    try { Origin.from(event); } catch (e) { rejected = e instanceof TypeError; }
    return [here.isSameOrigin(Origin.from(child)), here.isSameOrigin(Origin.from(anchor)),
      Origin.from(foreign).isSameOrigin(foreign), sentHere, rejected];
  });
  assert.deepEqual(checks, [true, true, true, true, true]);
}

export async function originSandbox({page}, base) {
  await page.goto(base + '/local-worker/');
  const checks = await page.evaluate(async () => {
    const receive = () => new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.sandbox = 'allow-scripts';
      frame.srcdoc = `<script>
        const url = URL.createObjectURL(new Blob(['x']));
        parent.postMessage(Origin.from(self).isSameOrigin(Origin.from(url)), '*');
        parent.postMessage('done', '*');
      <\/script>`;
      const messages = [];
      function onMessage(e) {
        if (e.source !== frame.contentWindow) return;
        messages.push(e);
        if (messages.length === 2) {
          removeEventListener('message', onMessage);
          resolve(messages);
        }
      }
      addEventListener('message', onMessage);
      document.body.appendChild(frame);
    });
    const [first, second] = await receive();
    const [other] = await receive();
    const a = Origin.from(first);
    let refused = false;
    try { Origin.from(first.source); } catch (e) { refused = e instanceof TypeError; }
    return [first.data, refused, a.opaque, a.isSameOrigin(Origin.from(second)),
      a.isSameSite(Origin.from(other)), a.isSameOrigin(Origin.from(self))];
  });
  assert.deepEqual(checks, [true, true, true, true, false, false]);
}

export async function originWebSocket({page}, base) {
  await page.goto(base + '/');
  const matched = await page.evaluate(() => new Promise((resolve, reject) => {
    const ws = new WebSocket(location.href.replace(/^http/, 'ws'));
    ws.onopen = () => ws.send('hello');
    ws.onerror = () => reject(new Error('WebSocket failed'));
    ws.onmessage = event => {
      ws.close();
      Object.defineProperty(event, 'origin', {value:'https://spoof.invalid'});
      try { resolve(Origin.from(event).isSameOrigin(Origin.from(ws.url))); }
      catch (error) { reject(error); }
    };
  }));
  assert.equal(matched, true);
}
