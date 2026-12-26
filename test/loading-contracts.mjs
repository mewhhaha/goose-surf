// Page tests about loads that outlive the document they were made for.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// A document can still ask for things while its replacement is on the way.
// Taking its place cancels those requests, which must not look like failures
// of the new document's own scripts.
export const replacedRequests = async ({ page }) => {
  let sendSecond, askedLate;
  const second = new Promise(r => { sendSecond = r; });
  const late = new Promise(r => { askedLate = r; });
  const waiting = [];
  const server = createServer(async (q, r) => {
    const { pathname } = new URL(q.url, 'http://x');
    const send = (type, text) => { r.writeHead(200, { 'content-type': type }); r.end(text); };
    // By then the next page has been asked for. These are the page's first
    // requests, so their numbers are those of the next page's scripts.
    if (pathname === '/first') return send('text/html', `<!doctype html><script>setTimeout(() => {
      for (let i = 0; i < 3; i++) fetch('/held' + i).catch(() => {});
    }, 300)</script>`);
    if (pathname.startsWith('/held')) { waiting.push(r); if (waiting.length === 3) askedLate(); return; }
    if (pathname === '/second') {
      await second;
      return send('text/html', '<!doctype html><script src="/a.js"></script><script src="/b.js"></script><script>list.push(typeof fromA, typeof fromB)</script>');
    }
    // Long after the replies to the cancelled requests.
    if (pathname === '/a.js') return setTimeout(send, 150, 'text/javascript', 'var list = [], fromA = 1; list.push("a")');
    if (pathname === '/b.js') return setTimeout(send, 100, 'text/javascript', 'var fromB = 1; list.push("b")');
    r.writeHead(404); r.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, errors = [];
  const failed = e => errors.push(e.message);
  page.on('pageerror', failed);
  try {
    await page.goto(base + '/first');
    const there = page.goto(base + '/second');
    there.catch(() => {});
    await late;
    sendSecond();
    await there;
    assert.deepEqual(await page.evaluate(() => list), ['a', 'b', 'number', 'number']);
    assert.deepEqual(errors, []);
  } finally {
    page.off('pageerror', failed);
    sendSecond();
    for (const r of waiting) r.destroy();
    server.closeAllConnections(); server.close();
  }
};

// Serves `files` (path to [type, body, headers]). Files under /held/ are
// answered once `release` is called. `asked` has what was asked for, in order.
const loadingServer = async files => {
  const asked = [], held = [];
  let open = false;
  const server = createServer((q, r) => {
    const [type, body, headers] = files[new URL(q.url, 'http://x').pathname] ?? [];
    const answer = () => { r.writeHead(type ? 200 : 404, { 'content-type': type ?? 'text/plain', ...headers }); r.end(body); };
    asked.push(q.url);
    if (q.url.startsWith('/held/') && !open) held.push(answer); else answer();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const until = async (what, done) => {
    for (const end = Date.now() + 5000; !done();) {
      assert.ok(Date.now() < end, `${what}: ${asked}`);
      await new Promise(r => setTimeout(r, 5));
    }
  };
  return {
    asked, until, base: `http://127.0.0.1:${server.address().port}`,
    release: () => { open = true; for (const answer of held.splice(0)) answer(); },
    close: () => { server.closeAllConnections(); server.close(); },
  };
};
const JS = 'text/javascript', DOT = ['image/gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')];

// What comes after a script that is still on its way is asked for meanwhile,
// once, and only if the page is going to use it.
export const sourceReadAhead = async ({ page }) => {
  const wanted = ['/sub/a.js', '/sub/b.js', '/sub/s.css', '/sub/i.gif?a=1&b=2', '/sub/wide.gif', '/sub/poster.gif', '/sub/svg.gif', '/sub/button.gif', '/sub/shadow.gif'];
  const files = { '/held/first.js': [JS, 'var list = ["first"]; document.write("<p id=written></p>")'], '/sub/a.js': [JS, 'list.push("a")'], '/sub/b.js': [JS, 'list.push("b")'], '/sub/s.css': ['text/css', 'p{width:77px}'] };
  for (const path of wanted.filter(x => x.includes('.gif'))) files[path.split('?')[0]] = DOT;
  files['/'] = ['text/html', `<!doctype html><script src="/held/first.js"></script><base href="/sub/">
    <!-- <img src="no1.gif"> --><script src="a.js"></script><script src='b.js'></script><link rel=stylesheet href=s.css>
    <img alt="<img src=no2.gif>" src="i.gif?a=1&amp;b=2"><textarea><img src="no3.gif"></textarea><template><img src="no4.gif"></template>
    <picture><source media="(min-width:1px)" srcset="wide.gif"><img src="no5.gif"></picture><video poster="poster.gif"></video>
    <svg><image href="svg.gif"/><title><script>"<img src=no6.gif>"</script></title></svg><input type="image" src="button.gif">
    <div><template shadowrootmode="open"><img src="shadow.gif"></template></div><script>"<img src='no7.gif'>"</script>
    <script type="text/x" src="no8.js"></script><script nomodule src="no9.js"></script><link rel=stylesheet media="not all" href="late.css">
    <img loading="lazy" src="lazy.gif" style="position:absolute;top:90000px"><script>list.push('last')</script>`];
  const server = await loadingServer(files);
  try {
    const loaded = page.goto(server.base + '/');
    loaded.catch(() => {});
    await server.until('all asked for', () => wanted.every(x => server.asked.includes(x)));
    // Nothing else, and the page has not gone on.
    assert.deepEqual([...server.asked].filter(x => x !== '/favicon.ico').sort(), ['/', '/held/first.js', ...wanted].sort());
    server.release();
    await loaded;
    assert.deepEqual(await page.evaluate(() => [list, document.querySelector('#written').getBoundingClientRect().width,
      [...document.images].filter(i => i.loading !== 'lazy').map(i => i.naturalWidth)]), [['first', 'a', 'b', 'last'], 77, [1, 1]]);
    for (const x of wanted) assert.equal(server.asked.filter(y => y === x).length, 1, x + ' of ' + server.asked);
    assert.ok(!server.asked.some(x => /no\d/.test(x)), String(server.asked));
  } finally { server.release(); server.close(); }
};

// Reading ahead and the parser go by the same content security policy.
export const policiesReadAhead = async ({ page }) => {
  const files = { '/held/first.js': [JS, 'var ran = []'], '/yes.js': [JS, 'ran.push("yes")'], '/no.js': [JS, 'ran.push("no")'], '/dynamic.js': [JS, 'ran.push("dynamic")'], '/a.gif': DOT };
  files['/'] = ['text/html', `<!doctype html><script nonce=n src="/held/first.js"></script>
    <meta http-equiv="content-security-policy" content="img-src 'none'">
    <script nonce=n src="/yes.js"></script><script src="/no.js"></script><img src="/a.gif">
    <script nonce=n>{ const s = document.createElement('script'); s.src = '/dynamic.js'; document.head.append(s); }</script>`,
  { 'content-security-policy': "script-src 'nonce-n' 'strict-dynamic' 'self'" }];
  const server = await loadingServer(files);
  try {
    const loaded = page.goto(server.base + '/');
    loaded.catch(() => {});
    await server.until('the script with a nonce', () => server.asked.includes('/yes.js'));
    server.release();
    await loaded;
    assert.deepEqual(await page.evaluate(() => [ran, document.images[0].naturalWidth]), [['yes', 'dynamic'], 0]);
    assert.deepEqual(server.asked.filter(x => x === '/no.js' || x === '/a.gif'), []);
  } finally { server.release(); server.close(); }
};

// Preloads in headers and in links are used by what needs them, and the load
// event doesn't wait for those that nothing needs.
export const preloadedOnce = async ({ page }) => {
  const files = { '/a.js': [JS, 'var a = 1'], '/s.css': ['text/css', 'p{width:77px}'], '/held/unused.gif': DOT };
  files['/'] = ['text/html', `<!doctype html><link rel=preload as=style href="/s.css"><link rel=preload as=image href="/held/unused.gif">
    <link rel=preload as=script href="/skipped.js" media="not all"><link rel=stylesheet href="/s.css"><p></p><script src="/a.js"></script>`,
  { link: '</a.js>; rel=preload; as=script, </other.js>; rel="preload"; as="script"; media="not all"' }];
  const server = await loadingServer(files);
  try {
    await page.goto(server.base + '/');
    assert.deepEqual(await page.evaluate(() => [a, document.querySelector('p').getBoundingClientRect().width]), [1, 77]);
    assert.deepEqual(server.asked.filter(x => x !== '/favicon.ico').sort(), ['/', '/a.js', '/held/unused.gif', '/s.css']);
  } finally { server.release(); server.close(); }
};
