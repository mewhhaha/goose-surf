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
