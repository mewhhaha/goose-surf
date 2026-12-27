// Page tests about what a page keeps (IndexedDB) and what its policies let it
// do (content security policy, trusted types), and links to named windows.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// Serves `files` (path to [type, body, headers]) and calls `run` with the
// server's address and what was asked of it, as [path, body].
const served = async (files, run) => {
  const asked = [];
  const server = createServer((q, r) => {
    let body = '';
    q.on('data', x => { body += x; });
    q.on('end', () => {
      const path = new URL(q.url, 'http://x').pathname, [type, text, headers] = files[path] ?? [];
      asked.push([path, body, q.headers]);
      r.writeHead(type === 'move' ? 302 : type ? 200 : 404, { 'content-type': type ?? 'text/plain', ...headers });
      r.end(text);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try { return await run(`http://127.0.0.1:${server.address().port}`, asked); } finally { server.closeAllConnections(); server.close(); }
};
const until = async (what, ok) => {
  for (const end = Date.now() + 5000; !await ok();) {
    assert.ok(Date.now() < end, `waited for ${what}`);
    await new Promise(r => setTimeout(r, 20));
  }
};
const policy = text => ({ 'content-security-policy': text });

// A database keeps its records, indexes and versions, and a transaction that
// is aborted leaves nothing behind.
export const keptRecords = ({ page }) => served({ '/': ['text/html', '<!doctype html>'] }, async base => {
  await page.goto(base + '/');
  const seen = await page.evaluate(async () => {
    const done = q => new Promise((y, n) => { q.onsuccess = () => y(q.result); q.onerror = () => n(q.error); });
    const open = (v, up) => { const q = indexedDB.open('kept', v); q.onupgradeneeded = e => up?.(q.result, q.transaction, e); return done(q); };
    let db = await open(1, d => {
      const s = d.createObjectStore('s', { keyPath: 'id', autoIncrement: true });
      s.createIndex('tag', 'tags', { multiEntry: true });
    });
    let t = db.transaction('s', 'readwrite');
    const keys = await Promise.all([{ tags: ['a', 'b'] }, { tags: ['b'] }, { tags: [], at: new Date(5) }].map(x => done(t.objectStore('s').add(x))));
    await new Promise(r => { t.oncomplete = r; });
    t = db.transaction('s', 'readwrite');
    t.objectStore('s').clear();
    t.abort();
    await new Promise(r => { t.onabort = r; });
    const s = db.transaction('s').objectStore('s');
    const walked = await new Promise(r => {
      const out = [], q = s.index('tag').openCursor(null, 'prev');
      q.onsuccess = () => { const c = q.result; if (!c) r(out); else { out.push([c.key, c.primaryKey]); c.continue(); } };
    });
    const at = (await done(s.get(3))).at.getTime(), some = await done(s.getAllKeys(IDBKeyRange.lowerBound(1, true)));
    db.close();
    const versions = [];
    db = await open(2, (d, tr, e) => versions.push(e.oldVersion, e.newVersion, [...tr.objectStoreNames].join()));
    db.close();
    await done(indexedDB.deleteDatabase('kept'));
    // Every frame has a database factory that works, the first and later ones.
    for (let i = 0; i < 3; i++) {
      const f = document.body.appendChild(document.createElement('iframe')), q = f.contentWindow.indexedDB.open('inFrame' + i);
      if (q.readyState !== 'pending') throw new Error('frame ' + i);
      f.remove();
      if (typeof q.readyState !== 'string') throw new Error('removed frame ' + i);
    }
    return { keys, walked, at, some, versions, left: (await indexedDB.databases()).length };
  });
  assert.deepEqual(seen, { keys: [1, 2, 3], walked: [['b', 2], ['b', 1], ['a', 1]], at: 5, some: [2, 3], versions: [1, 2, 's'], left: 0 });
});

// What a policy refuses doesn't run or load, the page is told, and so is the
// server. The tools that drive the page aren't held to it.
export const refusedByPolicy = ({ page }) => served({
  '/': ['text/html', `<!doctype html><script nonce=n>
      var ran = [], told = [];
      addEventListener('securitypolicyviolation', e => told.push([e.effectiveDirective, new URL(e.blockedURI, location).pathname]));
    </script><script>ran.push('plain')</script><script nonce=n>ran.push('nonce')</script>
    <p id=p style="width:77px" onclick="ran.push('handler')"></p><img src=/no.gif>
    <script nonce=n>try { eval('ran.push(1)') } catch (e) { ran.push(e.name) } p.style.height = '9px'; p.click(); fetch('/moved').catch(() => ran.push('moved'))</script>`,
  policy("default-src 'self'; script-src 'nonce-n'; img-src 'none'; connect-src 'self'; report-uri /told")],
  '/moved': ['move', '', { location: 'http://127.0.0.1:1/elsewhere' }], '/told': ['text/plain', ''],
}, async (base, asked) => {
  await page.goto(base + '/');
  await until('the refused redirect', () => page.evaluate(() => ran.includes('moved')));
  const { ran, told, width, height } = await page.evaluate(() => ({ ran, told, width: getComputedStyle(p).width !== '77px', height: p.offsetHeight }));
  assert.deepEqual(ran, ['nonce', 'EvalError', 'moved']);
  assert.deepEqual([width, height], [true, 9]);
  for (const x of ['script-src-elem', 'script-src-attr', 'style-src-attr', 'img-src', 'script-src', 'connect-src']) assert.ok(told.some(([d]) => d === x), `told of ${x}`);
  assert.ok(!asked.some(([path]) => path === '/no.gif'));
  await until('the reports', () => asked.filter(([path]) => path === '/told').length >= told.length);
  const reports = asked.filter(([path]) => path === '/told').map(([, body]) => JSON.parse(body)['csp-report']);
  assert.equal(reports.find(r => r['effective-directive'] === 'img-src')['blocked-uri'], base + '/no.gif');
  // eval() itself, sent by the tools.
  assert.equal(await page.evaluate("eval('1 + 1')"), 2);
});

// Documents without an address of their own have the policies of the page
// that made them, also in a window that a script opens.
export const inheritedPolicies = ({ page }) => served({
  '/': ['text/html', `<!doctype html><script>var got = []; onmessage = e => got.push(e.data)</script>
    <iframe srcdoc="<script>parent.postMessage('srcdoc','*')</script>"></iframe>
    <iframe src=/other></iframe>`, policy("script-src 'self' 'unsafe-inline'; frame-src 'self' blob: data:")],
  '/other': ['text/html', `<!doctype html><script>try { eval('1'); parent.postMessage('other may', '*') } catch { parent.postMessage('other may not', '*') }</script>`],
}, async base => {
  await page.goto(base + '/');
  await page.evaluate(() => {
    const code = where => `<script>try { eval('1'); parent.postMessage('${where} may', '*') } catch { parent.postMessage('${where} may not', '*') }</` + 'script>';
    for (const url of [URL.createObjectURL(new Blob([code('blob')], { type: 'text/html' })), 'data:text/html,' + encodeURIComponent(code('data'))]) document.body.append(Object.assign(document.createElement('iframe'), { src: url }));
  });
  await until('the frames', () => page.evaluate(() => got.length === 4));
  assert.deepEqual((await page.evaluate(() => got)).sort(), ['blob may not', 'data may not', 'other may', 'srcdoc']);
});

// Strings only become markup or code through a policy, and what the default
// policy makes of them is what counts.
export const trustedStrings = ({ page }) => served({ '/': ['text/html', '<!doctype html><p id=p></p><script>var ran = []</script>', policy("require-trusted-types-for 'script'; trusted-types mine default")] }, async base => {
  await page.goto(base + '/');
  assert.deepEqual(await page.evaluate(() => {
    const out = [], t = f => { try { out.push(f()); } catch (e) { out.push(e.name); } };
    t(() => { p.innerHTML = '<b>x</b>'; return p.innerHTML; });
    t(() => { p.setAttribute('onclick', 'ran.push(1)'); return 'set'; });
    t(() => trustedTypes.createPolicy('other', {}).name);
    const mine = trustedTypes.createPolicy('mine', { createHTML: s => s.toUpperCase(), createScript: s => s });
    t(() => { p.innerHTML = mine.createHTML('<b>y</b>'); return p.innerHTML; });
    t(() => { p.innerHTML = { toString: () => '<i>' }; return p.innerHTML; });
    trustedTypes.createPolicy('default', { createHTML: (s, type, sink) => { out.push(sink); return s.replace('z', 'q'); }, createScript: s => 'ran.push(2)' });
    t(() => { p.innerHTML = '<u>z</u>'; return p.innerHTML; });
    const s = document.createElement('script');
    s.append('ran.push(1)');
    document.head.append(s);
    p.setAttribute('onclick', 'ran.push(1)');
    p.attributes.onclick.value = 'ran.push(3)';
    out.push(p.getAttribute('onclick'), ran.join());
    return out;
  }), ['TypeError', 'TypeError', 'TypeError', '<b>Y</b>', 'TypeError', 'Element innerHTML', '<u>q</u>', 'ran.push(2)', '2']);
});

// A link or form with the name of a window goes there, and opens it once.
export const namedWindows = async ({ page }) => {
  const child = ['text/html', '<!doctype html><script>document.title = name + ":" + !!opener</script>'];
  await served({
    '/': ['text/html', `<!doctype html><a id=a target=w href=/1>a</a><a id=b target=w href=/2>b</a><a id=c target=_blank href=/3>c</a>
      <a id=d target=v rel=noopener href=/4>d</a><form target=w action=/5 method=post><input name=x value=1><button id=e>e</button></form>`],
    '/1': child, '/2': child, '/3': child, '/4': child, '/5': child,
  }, async (base, asked) => {
    const others = () => page.context().pages().filter(p => p !== page);
    const before = others(), seen = async () => {
      const list = await Promise.all(others().filter(p => !before.includes(p)).map(async p => new URL(p.url()).pathname + ' ' + await p.title().catch(() => '')));
      return list.sort().join('; ');
    };
    const click = async (id, want) => { await page.evaluate(i => { document.getElementById(i).click(); }, id); let now; await until(`${id}: ${want}`, async () => (now = await seen()) === want).catch(e => assert.equal(now, want, e.message)); };
    await page.goto(base + '/');
    try {
      await click('a', '/1 w:true');
      await click('b', '/2 w:true');
      await click('c', '/2 w:true; /3 :false');
      await click('d', '/2 w:true; /3 :false; /4 v:false');
      await click('e', '/3 :false; /4 v:false; /5 w:true');
      assert.equal(asked.find(([path]) => path === '/5')[1], 'x=1');
    } finally { for (const p of others()) if (!before.includes(p)) await p.close(); }
  });
};

// Strict code can't write to what the global object only shows, and the
// comments that old pages hide scripts with end where they always did.
export const strictGlobalsAndOldComments = async ({ page }) => {
  await page.goto('about:blank');
  assert.deepEqual(await page.evaluate(() => {
    const t = f => { try { f(); return 'ok'; } catch (e) { return e.name; } };
    return [t(() => { 'use strict'; undefined = 1; }), t(() => { 'use strict'; NaN = 1; }), t(new Function('undefined = 1')), typeof undefined];
  }), ['TypeError', 'TypeError', 'ok', 'undefined']);
  assert.deepEqual(await page.evaluate(() => ['1\n<!-- x\n  --> y\n+1', '--> x\n3', 'let q = 3; q-->0', '/*\n*/--> x\n4'].map(s => (0, eval)(s))), [2, 3, true, 4]);
};
