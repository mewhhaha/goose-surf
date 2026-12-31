// What keeps a page from other sites and from the computer. The second half
// lets a page speak for its engine process, as if that had been taken over.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { connect, createServer as listen } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv[2] === '--from') {
  // In place of ks-engine: passes everything on, but `RAW…` on the console
  // goes to the host as a line of the engine.
  const [, , , path, assets] = process.argv, inner = join(dirname(path), 'inner');
  const factory = spawn(join(dirname(assets), 'ks-engine'), ['--from', inner, assets], { stdio: ['pipe', 'pipe', 'inherit'] });
  process.stdin.on('end', () => factory.stdin.end()).resume();
  factory.on('exit', () => process.exit());
  await once(factory.stdout, 'data');
  listen(c => {
    const engine = connect(inner);
    let rest = Buffer.alloc(0);
    c.pipe(engine);
    engine.on('data', d => {
      rest = Buffer.concat([rest, d]);
      for (let i; (i = rest.indexOf(10)) >= 0; rest = rest.subarray(i + 1)) {
        const line = rest.subarray(0, i + 1);
        let said;
        try { said = JSON.parse(line).params?.args?.[0]?.value; } catch {}
        c.write(typeof said === 'string' && said.startsWith('RAW') ? said.slice(3) + '\n' : line);
      }
    });
    for (const [a, b] of [[c, engine], [engine, c]]) a.on('close', () => b.destroy()).on('error', () => {});
  }).listen(path, () => process.stdout.write('\n'));
} else await test();

async function test() {
  const root = fileURLToPath(new URL('../', import.meta.url)), out = resolve(process.env.KS_OUT || join(root, 'out'));
  const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || join(root, 'examples')) + '/')('playwright-core');
  const dir = mkdtempSync(join(tmpdir(), 'borders-')), log = [];
  const server = createServer((q, r) => {
    const u = new URL(q.url, 'http://x'), headers = { 'content-type': 'text/html' };
    log.push({ method: q.method, path: u.pathname, cookie: q.headers.cookie ?? '', type: q.headers['content-type'], a: q.headers['x-a'] });
    if (u.pathname === '/set') headers['set-cookie'] = ['lax=1; SameSite=Lax', 'def=1', 'ho=server; HttpOnly'];
    if (u.searchParams.has('xfo')) headers['x-frame-options'] = u.searchParams.get('xfo').split('|');
    if (u.searchParams.has('name')) Object.assign(headers, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${u.searchParams.get('name')}"` });
    r.writeHead(200, headers).end(u.searchParams.get('html') ?? '<title>x</title><p>shown');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address(), site = `http://127.0.0.1:${port}`, evil = `http://localhost:${port}`;
  const engine = join(dir, 'engine');
  writeFileSync(engine, `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(import.meta.url)}' "$@"\n`);
  chmodSync(engine, 0o755);
  const host = process.env.KS_HOST ? [resolve(process.env.KS_HOST)] : [process.execPath, join(root, 'host/ks-serve.mjs')];
  const child = spawn(host[0], [...host.slice(1), '--port', '0', '--engine', engine, '--assets', join(out, 'assets')], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
  let browser, failed = 0;
  try {
    const [line] = await once(child.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
    const context = browser.contexts()[0], pause = ms => new Promise(f => setTimeout(f, ms));
    const until = async f => { for (let i = 0; i < 100; i++, await pause(30)) { const v = await f(); if (v) return v; } throw Error('nothing came: ' + f); };
    const asked = path => until(() => log.find(l => l.path === path));
    const say = (page, line) => page.evaluate(l => console.log('RAW' + l), JSON.stringify(line));
    const put = (page, html) => page.evaluate(h => { document.body.innerHTML = h; }, html);
    const home = await context.newPage();
    await home.goto(site + '/set');
    await home.evaluate(() => { localStorage.k = 'mine'; });
    const check = async (name, f) => {
      const page = await context.newPage();
      await page.goto(evil + '/start');
      log.length = 0;
      try { await f(page); console.log('ok   ' + name); }
      catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message.split('\n').slice(0, 4).join(' ')); }
      await page.close();
    };

    await check('a frame and a POST from another site take no Lax cookie', async page => {
      await put(page, `<iframe src="${site}/framed"></iframe>`);
      assert.equal((await asked('/framed')).cookie, '');
      await page.evaluate(u => { document.body.innerHTML = `<form method=post action="${u}">`; document.forms[0].submit(); }, site + '/post');
      assert.equal((await asked('/post')).cookie, '');
    });
    await check('a link from another site and a frame of the own site take it', async page => {
      await page.evaluate(u => { location.href = u; }, site + '/link');
      assert.match((await asked('/link')).cookie, /lax=1.*def=1/);
      await page.waitForURL(site + '/link');
      await put(page, `<iframe src="${site}/own"></iframe>`);
      assert.match((await asked('/own')).cookie, /lax=1/);
    });
    await check('a script leaves an HttpOnly cookie as it is', async page => {
      await page.goto(site + '/x');
      await page.evaluate(() => { document.cookie = 'ho=script'; document.cookie = 'def=2'; });
      await page.goto(site + '/after');
      assert.match(log.at(-1).cookie, /ho=server/);
      assert.match(log.at(-1).cookie, /def=2/);
    });
    for (const [value, shown] of [['ALLOWALL', true], ['nonsense', true], ['DENY', false], ['SAMEORIGIN', false], ['SAMEORIGIN|SAMEORIGIN', false], ['DENY|DENY', false], ['DENY|SAMEORIGIN', false]])
      await check(`X-Frame-Options ${value} ${shown ? 'shows' : 'refuses'}`, async page => {
        await put(page, `<iframe src="${site}/f?xfo=${encodeURIComponent(value)}"></iframe>`);
        await asked('/f'); await pause(150);
        assert.equal(page.frames()[1].url().startsWith(site), shown);
      });
    await check('SAMEORIGIN counts every ancestor', async page => {
      const inner = `<iframe src="${site}/f?xfo=SAMEORIGIN"></iframe>`, middle = `${site}/middle?html=${encodeURIComponent(inner)}`;
      await page.goto(middle);
      assert.equal((await until(() => page.frames().find(f => f.url().includes('/f?')))).url(), site + '/f?xfo=SAMEORIGIN');
      await page.goto(evil + '/start');
      log.length = 0;
      await put(page, `<iframe src="${middle}"></iframe>`);
      await asked('/f'); await pause(150);
      assert.ok(!page.frames().some(f => f.url().includes('/f?')));
    });

    await check('a download leaves files that are there, and what links lead to', async page => {
      const to = mkdtempSync(join(dir, 'to-'));
      writeFileSync(join(to, 'a.json'), 'mine'); writeFileSync(join(dir, 'outside'), 'mine'); symlinkSync(join(dir, 'outside'), join(to, 'link'));
      const session = await browser.newBrowserCDPSession();
      await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: to });
      for (const n of ['a.json', 'link']) await page.evaluate(u => { const f = document.createElement('iframe'); f.src = u; document.body.append(f); }, `${evil}/dl?name=${n}`);
      await until(() => readdirSync(to).length === 4); await pause(100);
      assert.deepEqual(readdirSync(to).sort(), ['a (1).json', 'a.json', 'link', 'link (1)']);
      assert.equal(readFileSync(join(to, 'a.json'), 'utf8') + readFileSync(join(dir, 'outside'), 'utf8'), 'minemine');
      assert.ok(lstatSync(join(to, 'link')).isSymbolicLink());
      assert.match(readFileSync(join(to, 'a (1).json'), 'utf8'), /shown/);
    });

    await check('an engine can not say that its document is of another site', async page => {
      await say(page, { sameDocument: site + '/x', how: 0 }); await pause(100);
      assert.equal(page.url(), evil + '/start');
      await say(page, { sameDocument: evil + '/other', how: 0 });
      await until(() => page.url() === evil + '/other');
    });
    await check('an engine can not write a document of another site', async page => {
      const heard = [];
      page.on('console', m => heard.push(m.text()));
      const frame = (key, url) => ({ post: 'frame', data: { container: 'iframe', key, url, html: '<script>console.log("in " + origin)</script>', first: true, name: '', allow: null } });
      await say(page, frame(9998, site + '/x')); await say(page, frame(9999, evil + '/y'));
      await until(() => heard.includes('in ' + evil)); await pause(100);
      assert.ok(!heard.includes('in ' + site));
    });
    await check('an engine can not start a worker of another site', async page => {
      const text = `indexedDB.databases().then(() => fetch('${evil}/worker?' + origin))`;
      for (const id of [5, 6]) await say(page, { post: 'worker', data: { id, url: (id === 5 ? site : evil) + '/w.js', text, name: '', service: {}, parent: { origin: site, originKey: site } } });
      await asked('/worker'); await pause(200);
      assert.equal(log.filter(l => l.path === '/worker').length, 1);
    });
    await check('an engine sends another site no more than a form could', async page => {
      const ask = (id, kind, method, headers, body) => say(page, { post: 'fetch', data: { id, kind, mode: 'no-cors', method, credentials: 'include', url: `${site}/${id}`, headers, body, stream: true } });
      await ask(7771, 'fetch', 'DELETE', []); await ask(7772, 'image', 'PUT', []);
      await ask(7773, 'fetch', 'POST', [['x-a', '1'], ['content-type', 'application/json']], '{}');
      const got = await asked('/7773'); await pause(100);
      assert.deepEqual(log.filter(l => /^\/777/.test(l.path)).map(l => l.path), ['/7773']);
      assert.equal(got.a, undefined);
      assert.notEqual(got.type, 'application/json');
    });
    await check('the host itself names the sender of a message, and checks whom it is for', async page => {
      await put(page, `<iframe src="${site}/f"></iframe>`);
      const frame = await until(() => page.frames().find(f => f.url() === site + '/f'));
      await frame.evaluate(() => { globalThis.got = []; onmessage = e => got.push([e.origin, e.data]); });
      await page.evaluate(([site, evil]) => {
        frames[0].postMessage('one', '*'); frames[0].postMessage('two', site); frames[0].postMessage('three', evil);
      }, [site, evil]);
      await until(() => frame.evaluate(() => got.length === 2)); await pause(100);
      assert.deepEqual(await frame.evaluate(() => got), [[evil, 'one'], [evil, 'two']]);
    });
    assert.equal(await home.evaluate(() => localStorage.k), 'mine');
  } finally {
    await browser?.close().catch(() => {});
    child.kill(); server.close(); server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
  process.exitCode = failed ? 1 : 0;
}
