// What a page sends can be of any size and kind. It arrives whole, or only that
// page ends: other tabs and other clients go on, and the host gives the memory
// back. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {connect} from 'node:net';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
const server = createServer((req, res) => {
  if (req.method === 'POST') {
    let size = 0;
    req.on('data', data => { size += data.length; });
    req.on('end', () => res.end(String(size)));
    return;
  }
  if (req.url.startsWith('/file')) {
    res.setHeader('Cache-Control', 'max-age=600');
    res.end(Buffer.alloc(8e6, 'file'));
    return;
  }
  res.setHeader('Content-Type', req.url === '/' ? 'text/html' : 'text/plain');
  res.end(req.url === '/' ? '<title>huge</title>' : Buffer.alloc(60e6, 'body'));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const memory = () => /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${host.pid}/status`, 'utf8'))[1] / 1024;
let browser, second;
try {
  const [line] = await once(host.stdout, 'data');
  const endpoint = /ws:\S+/.exec(String(line))[0];
  browser = await chromium.connectOverCDP(endpoint);
  second = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  const other = await context.newPage();
  await other.evaluate(() => { window.answer = 42; });
  const before = native ? memory() : 0;

  // The host gives memory back within seconds.
  async function settled(extra) {
    const end = Date.now() + 15000;
    while (memory() > before + extra && Date.now() < end) await new Promise(done => setTimeout(done, 250));
    assert.ok(memory() <= before + extra, `the host keeps ${memory() | 0} MB, ${before | 0} MB before`);
  }
  async function check(name, action, mayEnd = false) {
    const start = Date.now(), page = await context.newPage();
    await page.goto(url);
    let ended = false;
    try { await action(page); }
    catch (error) {
      if (!mayEnd || !/Target crashed|closed/.test(error.message)) throw error;
      ended = true;
    }
    assert.equal(host.exitCode, null, name);
    assert.equal(await other.evaluate(() => window.answer), 42, name);
    assert.ok(second.isConnected() && second.version(), name);
    await page.close();
    console.log(`${name}: ${ended ? 'only the page ended' : 'arrived'}, ${Date.now() - start} ms`);
  }

  await check('100 MB string', async page => {
    const text = await page.evaluate(() => '0123456789'.repeat(1e7));
    assert.ok(text === '0123456789'.repeat(1e7));
  });
  await check('60 MB string with escapes', async page => {
    const text = await page.evaluate(() => 'ab"\n'.repeat(5e6) + '雪'.repeat(1e7));
    assert.ok(text === 'ab"\n'.repeat(5e6) + '雪'.repeat(1e7));
  });
  await check('80 MB in an object', async page => {
    const value = await page.evaluate(() => ({list: [1, 'x'.repeat(8e7)], end: true}));
    assert.ok(value.end && value.list[1] === 'x'.repeat(8e7));
  });
  await check('console message', async page => {
    const [message] = await Promise.all([page.waitForEvent('console'), page.evaluate(() => console.log('y'.repeat(6e7)))]);
    assert.equal(message.text().length, 6e7);
  });
  await check('response body', async page => {
    assert.equal(await page.evaluate(() => fetch('/body').then(r => r.text()).then(t => t.length + t.slice(-4))), '60000000body');
  });
  await check('uploads', async page => {
    const send = size => page.evaluate(size => fetch('/', {method: 'POST', body: new Uint8Array(size).fill(200)}).then(r => r.text()), size);
    assert.equal(await send(14e6), '14000000');
    assert.equal(await send(6e7), '60000000');
  });
  // Each context has a cache of its own, and all of them share one limit.
  await check('many downloads', async () => {
    const contexts = [];
    for (let i = 0; i < 5; i++) {
      contexts.push(await browser.newContext());
      const page = await contexts[i].newPage();
      await page.goto(url);
      assert.equal(await page.evaluate(async () => {
        let size = 0;
        for (let i = 0; i < 12; i++) size += (await (await fetch('/file' + i)).arrayBuffer()).byteLength;
        return size;
      }), 96e6);
    }
    if (native) await settled(400);
    await Promise.all(contexts.map(context => context.close()));
  });
  await check('history state', page => page.evaluate(() => {
    for (let i = 0; i < 6; i++) history.pushState('z'.repeat(3e7) + i, '', '#' + i);
  }));
  // Past the limit for one message.
  await check('140 MB string', page => page.evaluate(() => 'x'.repeat(14e7)), true);
  await check('9 million objects', async page => {
    const session = await context.newCDPSession(page);
    await session.send('Runtime.evaluate', {expression: 'Array(9e6).fill({})', returnByValue: true});
  }, true);

  await check('eight tabs at once', async () => {
    const pages = await Promise.all(Array.from({length: 8}, () => context.newPage()));
    const lengths = await Promise.all(pages.map((page, i) => page.evaluate(i => String(i).repeat(4e7), i).then(text => text.length + text[0])));
    assert.deepEqual(lengths, pages.map((_, i) => '40000000' + i));
    await Promise.all(pages.map(page => page.close()));
  });

  // A client that asks for 1.2 GB and doesn't read it.
  if (native) await check('unread replies', async () => {
    const {hostname, port, pathname} = new URL(endpoint);
    const socket = connect(port, hostname);
    const next = async pattern => {
      let text = '';
      while (!pattern.test(text)) text += (await once(socket, 'data')).toString('latin1');
      return pattern.exec(text)[1];
    };
    const send = message => {
      const body = JSON.stringify(message).padEnd(126), head = Buffer.alloc(8); // a mask of zeros
      head.writeUInt32BE(0x81fe0000 + body.length);
      socket.write(Buffer.concat([head, Buffer.from(body)]));
    };
    socket.write(`GET ${pathname} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==\r\n\r\n`);
    await next(/(101)/);
    send({id: 1, method: 'Target.createTarget', params: {url: 'about:blank'}});
    const targetId = await next(/"targetId":"([^"]+)"/);
    send({id: 2, method: 'Target.attachToTarget', params: {targetId, flatten: true}});
    const sessionId = await next(/"sessionId":"([^"]+)"/);
    socket.pause();
    for (let id = 3; id < 43; id++) send({id, sessionId, method: 'Runtime.evaluate', params: {expression: "'x'.repeat(3e7)"}});
    await new Promise(done => setTimeout(done, 5000));
    assert.ok(memory() < before + 600, `${memory() | 0} MB for a client that doesn't read`);
    socket.destroy();
  });

  if (native) {
    await settled(100);
    console.log(`memory: ${before | 0} MB before, ${memory() | 0} MB after`);
  }
} finally {
  await second?.close().catch(() => {});
  await browser?.close().catch(() => {});
  host.kill();
  server.close();
  server.closeAllConnections();
}
