// Page tests about documents that scripts write into, workers, what goes wrong
// in one window of several, and what requests say about themselves.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// Serves `files` (path to a function of request and response, or to
// [type, body, headers]) and calls `run` with the address and what was asked.
const served = async (files, run) => {
  const asked = [];
  const server = createServer(async (q, r) => {
    const path = new URL(q.url, 'http://x').pathname, found = files[path];
    asked.push({ path, method: q.method, headers: q.headers });
    if (typeof found === 'function') return found(q, r);
    const [type, body, headers] = found ?? [];
    r.writeHead(type ? 200 : 404, { 'content-type': type ?? 'text/plain', ...headers });
    r.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try { return await run(`http://127.0.0.1:${server.address().port}/`, asked); } finally { server.closeAllConnections(); server.close(); }
};
const EMPTY = ['text/html', '<!doctype html><body>'];

// Text after <plaintext> arrives letter by letter, a script that was written
// closes the document, and one that only has a doctype has no root yet.
export const writtenDocuments = async ({ page }) => {
  await page.setContent('<!doctype html><body>');
  const got = await page.evaluate(async () => {
    const frame = () => document.body.appendChild(document.createElement('iframe')).contentDocument;
    const out = {}, a = frame(), b = frame(), c = frame();
    for (const letter of '<body><script>for (const c of "<plaintext>a<b") document.write(c); parent.inside = document.querySelector("plaintext").textContent</' + 'script>') a.write(letter);
    out.plain = inside;
    a.close();
    const loaded = new Promise(r => { b.defaultView.frameElement.onload = r; });
    for (const letter of '<body><script>document.write("<p>x"); document.close()</' + 'script>') b.write(letter);
    await loaded;
    out.closed = [b.readyState, b.body.lastChild.textContent];
    const other = document.implementation.createHTMLDocument('');
    for (const d of [c, other]) if (d === c) {
      d.open(); d.write('<!doctype html>');
      const before = d.childNodes.length;
      d.close();
      out.doctype = [before, d.childNodes.length];
    }
    return out;
  });
  assert.deepEqual(got, { plain: 'a<b', closed: ['complete', 'x'], doctype: [1, 2] });
};

// document.open() stops what was to take the document's place, and what the
// document had asked for.
export const openStopsLoading = ({ page }) => served({
  '/': EMPTY, '/x': EMPTY, '/y': ['text/html', '<!doctype html><title>y</title>'], '/slow': () => {},
}, async base => {
  await page.goto(base);
  const got = await page.evaluate(async () => {
    const out = [], f = document.createElement('iframe'), loaded = () => new Promise(r => { f.onload = r; });
    f.src = '/slow'; document.body.append(f);
    const w = f.contentWindow;
    w.mark = 1;
    const asked = w.fetch('/x').then(() => 'came', e => e.name);
    f.contentDocument.open();
    out.push(await asked);
    // A new load works, in a window of its own.
    let wait = loaded(); f.src = '/y'; await wait;
    out.push(f.contentDocument.title, typeof f.contentWindow.mark);
    const again = f.contentWindow.fetch('/slow').then(() => 'came', e => e.name);
    f.contentWindow.location.href = '/x';
    f.contentDocument.open(); f.contentDocument.write('<title>written</title>'); f.contentDocument.close();
    out.push(await again);
    await new Promise(r => setTimeout(r, 100));
    out.push(f.contentDocument.title);
    return out;
  });
  assert.deepEqual(got, ['TypeError', 'y', 'undefined', 'TypeError', 'written']);
});

// The code of a javascript: URL that goes to another address doesn't show the
// text it ends with.
export const codeThatLeaves = ({ page }) => served({
  '/': ['text/html', `<!doctype html><body><a id=a href="javascript:location.href='/y'">x</a><script>a.click()</script>`], '/y': ['text/html', '<!doctype html><title>y</title>'],
}, async base => {
  await page.goto(base);
  await page.waitForFunction(() => document.title === 'y');
  assert.equal(await page.evaluate(() => location.pathname), '/y');
});

// Elements that the page's own XML parser makes keep the case of their names,
// and observers hear of a script before it runs.
export const xhtmlParser = ({ page }) => served({
  '/': ['application/xhtml+xml', `<html xmlns="http://www.w3.org/1999/xhtml"><body><script>
    ran = []; new MutationObserver(l => { for (const r of l) for (const n of r.addedNodes) if (n.tagName === 'script') n.type = 'text/plain'; }).observe(document.body, { childList: true });
  </script><script>ran.push(1)</script><p/></body></html>`],
}, async base => {
  await page.goto(base);
  assert.deepEqual(await page.evaluate(() => [ran.length, document.body.tagName, document.querySelector('p').nodeName, document.scripts[1].type]), [0, 'body', 'p', 'text/plain']);
});

// The handler that a body brings takes the place of the window's, and one that
// can't be compiled is none.
export const bodyHandlers = ({ page }) => served({
  '/': ['text/html', `<!doctype html><script>window.onmessage = () => { from = 'window' }</script><body onmessage="from = 'body'" onfocus="{">`],
}, async base => {
  await page.goto(base);
  assert.deepEqual(await page.evaluate(async () => {
    postMessage(1, '*'); await new Promise(r => setTimeout(r, 50));
    return [from, window.onfocus];
  }), ['body', null]);
});

// A rejected promise and an error belong to the window whose script made them.
export const rejectionsPerWindow = async ({ page }) => {
  await page.setContent('<!doctype html><iframe srcdoc="<script>reject = () => { Promise.reject(1) }; bad = () => { throw 2 }</script>"></iframe>');
  await page.waitForFunction(() => frames[0].reject);
  assert.deepEqual(await page.evaluate(async () => {
    const heard = [];
    for (const [name, w] of [['page', window], ['frame', frames[0]]]) {
      w.addEventListener('unhandledrejection', e => { heard.push([name, e.reason, e instanceof w.PromiseRejectionEvent]); e.preventDefault(); });
      w.addEventListener('error', e => { heard.push([name, e.error]); e.preventDefault(); });
    }
    frames[0].reject(); setTimeout(frames[0].bad); Promise.reject(3);
    await new Promise(r => setTimeout(r, 100));
    return heard.sort();
  }), [['frame', 1, true], ['frame', 2], ['page', 3, true]]);
};

// Objects of another window that stand for something can't be copied, like
// the page's own.
export const foreignObjects = async ({ page }) => {
  await page.setContent('<!doctype html><iframe></iframe>');
  assert.deepEqual(await page.evaluate(() => {
    const w = frames[0], can = v => { try { structuredClone(v); return true; } catch (e) { return e.name; } };
    return [w.document.body, w.performance, new w.Event('x'), new w.Date(0), new w.Map(), new w.Blob([])].map(can);
  }), ['DataCloneError', 'DataCloneError', 'DataCloneError', true, true, true]);
};

// Workers: a name, modules and errors, and scripts of other kinds are refused.
export const workerRules = ({ page }) => served({
  '/': EMPTY,
  '/w.js': ['text/javascript', `onmessage = e => {
    if (e.data === 'throw') throw new Error('from the worker');
    const tries = [];
    for (const u of ['/lib.js', '/text.csv']) try { importScripts(u); tries.push(lib); } catch (e) { tries.push(e.name); }
    postMessage([self.name, tries, performance.timeOrigin > 0, location.pathname]);
  }`],
  '/lib.js': ['text/javascript', 'lib = 5'], '/text.csv': ['text/csv', 'lib = 6'],
  '/picture': ['image/json', 'lib = 7'],
}, async base => {
  await page.goto(base);
  // Any type will do for a text module, but not for one with code.
  assert.deepEqual(await page.evaluate(async () => [(await import('/picture', { with: { type: 'text' } })).default,
    await import('/picture').catch(e => e.name)]), ['lib = 7', 'TypeError']);
  assert.deepEqual(await page.evaluate(async () => {
    const w = new Worker('/w.js', { name: 'one' });
    const next = (o, type) => new Promise(r => o.addEventListener(type, r, { once: true }));
    w.postMessage(0);
    const said = (await next(w, 'message')).data;
    w.postMessage('throw');
    const e = await next(w, 'error');
    e.preventDefault();
    const missing = await next(new Worker('/none.js'), 'error');
    return [said, /from the worker/.test(e.message), new URL(e.filename).pathname, missing.constructor.name];
  }), [['one', [5, 'NetworkError'], true, '/w.js'], true, '/w.js', 'Event']);
});

// A name and password in a URL are sent once the server has asked for them,
// and known from then on.
export const signIn = ({ page }) => {
  const secret = (q, r) => {
    const ok = q.headers.authorization === 'Basic ' + Buffer.from('ann:pass').toString('base64');
    r.writeHead(ok ? 200 : 401, { 'content-type': 'text/plain', ...(ok ? {} : { 'www-authenticate': 'Basic realm="here"' }) });
    r.end(ok ? 'in' : 'out');
  };
  return served({ '/': EMPTY, '/a/one': secret, '/a/two': secret }, async (base, asked) => {
    await page.goto(base);
    const got = await page.evaluate(async () => {
      const get = (url, ...login) => new Promise(r => { const x = new XMLHttpRequest(); x.open('GET', url, true, ...login); x.onloadend = () => r([x.status, x.responseText]); x.send(); });
      return [await get('/a/one', 'ann', 'pass'), await get('/a/two')];
    });
    assert.deepEqual(got, [[200, 'in'], [200, 'in']]);
    assert.deepEqual(asked.filter(a => a.path.startsWith('/a/')).map(a => [a.path, !!a.headers.authorization]), [['/a/one', false], ['/a/one', true], ['/a/two', true]]);
  });
};

// XMLHttpRequest: the charset of a text body, listeners for uploads that need
// the other site's word, and ranges of blobs.
export const requestDetails = ({ page }) => served({
  '/': EMPTY,
  '/echo': (q, r) => { r.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }); q.resume(); r.end(q.headers['content-type'] ?? 'none'); },
}, async (base, asked) => {
  await page.goto(base);
  const got = await page.evaluate(async other => {
    const send = (method, url, body, set = () => {}) => new Promise(r => { const x = new XMLHttpRequest(); x.open(method, url); set(x); x.onloadend = () => r([x.status, x.responseText]); x.send(body); });
    const blob = URL.createObjectURL(new Blob(['abcdef']));
    return [
      await send('POST', '/echo', 'x', x => x.setRequestHeader('Content-Type', 'text/plain;charset=iso-8859-1')),
      await send('GET', blob, null, x => x.setRequestHeader('Range', 'bytes=1-3')),
      await send('POST', other + 'echo', 'x'),
      await send('POST', other + 'echo', 'x', x => { x.upload.onprogress = () => {}; }),
    ];
  }, base.replace('127.0.0.1', 'localhost'));
  assert.deepEqual(got, [[200, 'text/plain;charset=UTF-8'], [206, 'bcd'], [200, 'text/plain;charset=UTF-8'], [200, 'text/plain;charset=UTF-8']]);
  assert.deepEqual(asked.filter(a => a.path === '/echo').map(a => a.method), ['POST', 'POST', 'OPTIONS', 'POST']);
});

// A URL with a line break and a "<" in the markup is one that was cut off.
export const danglingMarkup = ({ page }) => served({
  '/': ['text/html', `<!doctype html><body><img src="/one?\n<b>"><img src="/two?<b>"><img src="/three?\nb">`],
}, async (base, asked) => {
  await page.goto(base);
  await page.evaluate(() => fetch('/four?\n<').catch(() => {}));
  const paths = asked.map(a => a.path).filter(p => /^\/(one|two|three|four)$/.test(p)).sort();
  assert.deepEqual(paths, ['/three', '/two']);
});

// The times of a navigation: its redirects count when no other site was
// between, and each step comes after the one before.
export const navigationTimes = ({ page }) => served({
  '/': (q, r) => { r.writeHead(302, { location: '/end' }); r.end(); }, '/end': ['text/html', '<!doctype html><body>x', { 'server-timing': 'db;dur=5' }],
}, async base => {
  await page.goto(base);
  const got = await page.evaluate(() => {
    const e = performance.getEntriesByType('navigation')[0];
    const steps = ['startTime', 'redirectStart', 'redirectEnd', 'fetchStart', 'requestStart', 'responseStart', 'responseEnd', 'domInteractive', 'domContentLoadedEventStart', 'domComplete', 'loadEventStart'];
    return [e.redirectCount, e.type, e.redirectStart > 0, steps.every((s, i) => !i || e[s] >= e[steps[i - 1]]), e.serverTiming[0]?.duration, new URL(e.name).pathname];
  });
  assert.deepEqual(got, [1, 'navigate', true, true, 5, '/end']);
});

// Functions of a window or worker refuse to be called on another object, but
// take none at all, and the window of a frame.
export const foreignReceivers = async ({ page }) => {
  await page.setContent('<!doctype html><body><iframe></iframe>');
  const got = await page.evaluate(async () => {
    const run = (self, names) => {
      const args = { alert: [], cancelAnimationFrame: [1], cancelIdleCallback: [1], getComputedStyle: [self.document?.body], requestAnimationFrame: [() => {}], requestIdleCallback: [() => {}], structuredClone: [1] };
      return names.filter(name => {
        try { self[name].apply({}, args[name] ?? [true]); return true; } catch (e) { return !(e instanceof TypeError); }
      });
    };
    const shared = ['cancelAnimationFrame', 'reportError', 'requestAnimationFrame', 'structuredClone'];
    const worker = new Worker(URL.createObjectURL(new Blob([`postMessage((${run})(self, ${JSON.stringify([...shared, 'close', 'importScripts'])}))`])));
    const inWorker = await new Promise((done, failed) => { worker.onmessage = e => done(e.data); worker.onerror = e => failed(new Error(e.message)); });
    const bitmap = await createImageBitmap.call({}, new ImageData(1, 1)).then(() => 'made', e => e.name);
    const { structuredClone: copy, requestAnimationFrame: next } = window;
    return [run(window, [...shared, 'alert', 'cancelIdleCallback', 'confirm', 'getComputedStyle', 'prompt', 'requestIdleCallback']), inWorker, bitmap,
      copy(5), copy.call(frames[0], 6), typeof next(() => {})];
  });
  assert.deepEqual(got, [[], [], 'TypeError', 5, 6, 'number']);
};
