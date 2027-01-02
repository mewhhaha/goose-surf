// What a page may not have without end: text in its storage, arguments of a call, bytes in
// buffers and popups that open popups. Each used to end the page, as did the borders of a box
// whose background shows only in them. Found by WPT. KS_HOST names a native host; without it
// the Node host runs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
const server = createServer((request, response) => response.writeHead(200, {'content-type': 'text/html'}).end('<!doctype html>' +
  (request.url.startsWith('/chain') ? `<script>open('/chain?' + (1 + +location.search.slice(1)))</script>` : 'page')));
await once(server.listen(0, '127.0.0.1'), 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
let passed = 0, failed = 0;
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const check = async (name, look, want) => {
    const page = await browser.newPage();
    let got;
    try {
      await page.setViewportSize({width: 200, height: 200});
      await page.goto(origin);
      got = await look(page);
    } catch (e) { got = String(e.message).split('\n')[0]; }
    if (JSON.stringify(got) === JSON.stringify(want)) passed++;
    else { failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
    await page.close().catch(() => {});
  };

  await check('storage', async page => {
    const found = await page.evaluate(() => {
      const fill = (store, size) => {
        for (let n = 0; ; n++) try { store.setItem('k' + n, 'x'.repeat(size)); } catch (e) { return [n, e.name, e instanceof QuotaExceededError, e.quota]; }
      };
      const out = [fill(localStorage, 1 << 20), fill(sessionStorage, 1 << 20)];
      const tries = f => { try { f(); return 'taken'; } catch (e) { return e.name; } };
      // As much as there is room for, and not one character more.
      const left = 5 * 1024 * 1024 - 4 * ((1 << 20) + 2);
      out.push(tries(() => { localStorage.last = 'y'.repeat(left - 3); }), tries(() => { localStorage.last = 'y'.repeat(left - 4); }), tries(() => { localStorage.z = ''; }));
      // Less text fits in a full store.
      out.push(tries(() => { localStorage.k0 = 'short'; }), tries(() => { localStorage.z = ''; }), localStorage.length);
      return out;
    });
    // The next document and the next page count what is there already.
    await page.reload();
    const again = () => { try { localStorage.more = 'x'.repeat(1 << 20); return 'taken'; } catch (e) { return e.name; } };
    found.push(await page.evaluate(again));
    await page.evaluate(() => { localStorage.k1 += 'x'; });
    found.push(await page.evaluate(() => { localStorage.clear(); }) ?? 'cleared', await page.evaluate(again), await page.evaluate(() => { localStorage.clear(); return localStorage.length; }));
    return found;
  }, [[4, 'QuotaExceededError', true, null], [4, 'QuotaExceededError', true, null], 'QuotaExceededError', 'taken', 'QuotaExceededError', 'taken', 'taken', 6, 'QuotaExceededError', 'cleared', 'taken', 0]);

  await check('arguments', page => page.evaluate(() => {
    const count = function () { return arguments.length; }, tries = f => { try { return f(); } catch (e) { return e.name; } };
    const many = {length: 1e6}, began = performance.now();
    const out = [Reflect.apply(count, null, many), count.apply(null, many), Reflect.construct(function () { this.n = arguments.length; }, many).n, count.apply(null, Array(1e6))];
    for (let i = 0; i < 20; i++) Reflect.apply(count, null, many);
    out.push(performance.now() - began < 5000);
    for (const length of [2 ** 32, 2 ** 53]) out.push(tries(() => Reflect.apply(count, null, {length})), tries(() => count.apply(null, {length})), tries(() => Reflect.construct(Array, {length})));
    out.push(Reflect.apply(function () { return [...arguments]; }, null, {length: 3, 1: 'b'}));
    Object.prototype[2] = 'theirs';
    out.push(Reflect.apply(function () { return [...arguments]; }, null, {length: 3}));
    delete Object.prototype[2];
    // Spread into a call, and those of calls inside calls, which are all there at once.
    const wide = Array(3e6), list = Array(1e6).fill(1);
    class Sub extends Array { constructor(a) { super(...a); } }
    for (const f of [() => count(...wide), () => new count(...wide), () => new Sub(wide), () => count.bind(null, ...list).bind(null, ...list)(),
      () => count.bind(null, ...list).apply(null, list)]) out.push(tries(f));
    out.push(count(...list), new Sub(list).length);
    for (const call of [f => f.apply(null, list), f => Reflect.apply(f, null, list), f => f(...list), f => Reflect.construct(f, list), f => new f(...list), f => [1].map(() => f.apply(null, list)),
      f => f.bind(null, ...list)()]) {
      let deepest = 0;
      const down = function () { deepest++; call(down); };
      out.push(tries(() => down()), deepest < 401);
    }
    return out;
  }), [1e6, 1e6, 1e6, 1e6, true, ...Array(6).fill('RangeError'), [null, 'b', null], [null, null, 'theirs'],
    ...Array(5).fill('RangeError'), 1e6, 1e6, ...Array(7).fill(['RangeError', true]).flat()]);

  await check('buffers', page => page.evaluate(() => {
    const tries = f => { try { return f(); } catch (e) { return String(e); } };
    const out = [tries(() => new Int32Array(536870911).length), tries(() => new ArrayBuffer(2 ** 31 - 1).byteLength), tries(() => new ArrayBuffer(1, {maxByteLength: 2 ** 31 - 1}).resize(2 ** 31 - 1))];
    const memory = new WebAssembly.Memory({initial: 1});
    out.push(tries(() => memory.grow(32000)), memory.buffer.byteLength, tries(() => new WebAssembly.Memory({initial: 32000})));
    // The page goes on, and has room for what does fit.
    const big = new Uint8Array(3e8);
    big[big.length - 1] = 7;
    out.push(big.at(-1), memory.grow(1));
    // Copies take as much as the first one did.
    const copies = [], copy = f => tries(() => { for (let n = 0; n < 12; n++) copies.push(f()); return 'taken'; });
    out.push(copy(() => structuredClone(big.buffer)), copy(() => big.slice()), copy(() => big.buffer.slice(0)), copy(() => new Uint8Array(big)));
    return [...out, big.at(-1), copies.every(c => c.byteLength === 3e8)];
  }), [...Array(3).fill('RangeError: Array buffer allocation failed'), 'RangeError: WebAssembly.Memory.grow(): Maximum memory size exceeded', 65536, 'RangeError: WebAssembly.Memory(): could not allocate memory', 7, 1, ...Array(4).fill('RangeError: Array buffer allocation failed'), 7, true]);

  // A box with borders at the end of a long page, whose picture is made in strips, and one in a round clip.
  await check('borders', async page => {
    await page.setContent(`<!doctype html><body style="margin:0"><div style="height:1500px"></div>
      <div style="width:100px;height:100px;box-sizing:border-box;border:20px solid rgb(0,0,255);background:linear-gradient(red,red) border-box;background-clip:border-area"></div>
      <div style="width:100px;height:100px;border-radius:50px;overflow:hidden">
        <div style="width:100px;height:100px;box-sizing:border-box;border:20px solid rgb(0,0,255);background:linear-gradient(red,red);background-clip:text">text</div></div>`);
    const data = (await page.screenshot({fullPage: true})).toString('base64');
    return page.evaluate(async data => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const x = Object.assign(document.createElement('canvas'), {width: image.width, height: image.height}).getContext('2d');
      x.drawImage(image, 0, 0);
      return [image.height, ...[[10, 1510], [90, 1590], [50, 1550], [3, 1603], [50, 1610]].map(([a, b]) => [...x.getImageData(a, b, 1, 1).data.slice(0, 3)].join())];
    }, data);
  }, [1700, '0,0,255', '0,0,255', '255,255,255', '255,255,255', '0,0,255']);

  // Every one of these opens the next. The user can always open one more.
  await check('popups', async page => {
    await page.goto(origin + '/chain?0');
    const pages = () => page.context().pages().filter(p => p.url().startsWith(origin + '/chain'));
    for (let n = 0, last = Date.now(); Date.now() - last < 1500;) { await delay(100); if (pages().length !== n) { n = pages().length; last = Date.now(); } }
    const numbers = pages().map(p => +new URL(p.url()).search.slice(1)).sort((a, b) => a - b);
    const out = [numbers.length, numbers.at(-1), await page.evaluate(() => 1 + 1)];
    await Promise.all(pages().filter(p => p !== page).map(p => p.close()));
    return out;
  }, [21, 20, 2]);
  console.log(`${passed} passed, ${failed} failed`);
} finally {
  host.kill();
  server.close();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit(failed ? 1 : 0);
