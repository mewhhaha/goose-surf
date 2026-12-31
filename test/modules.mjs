// Scripts and modules: how they are asked for, what goes wrong with them and
// how the page hears of it, and what import() starts from.
// KS_HOST names a native host; COMPARE_CHROMIUM a browser to compare with; without
// either the Node host runs.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createServer as createRawServer} from 'node:net';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let host, browser, passed = 0, failed = 0;
const check = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { passed++; return; }
  failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
// Two sites that serve the same files. /open/ lets others read what is there.
let files = {}, asked = [];
const serve = async () => {
  const s = createServer((req, res) => {
    const path = req.url.split('?')[0], open = path.startsWith('/open/'), body = files[path.replace(/^\/open/, '')];
    asked.push({path: req.url, port: s.address().port, referer: req.headers.referer ?? null, cookie: req.headers.cookie ?? null, origin: req.headers.origin ?? null, accept: req.headers.accept, dest: req.headers['sec-fetch-dest']});
    const type = {js: 'text/javascript', json: 'application/json', css: 'text/css', html: 'text/html'}[path.split('.').pop()];
    const headers = {'content-type': type ?? 'text/plain', 'cache-control': 'no-store'};
    if (path === '/away.js') { res.writeHead(302, {location: files.away}); res.end(); return; }
    if (path.includes('quiet')) headers['referrer-policy'] = 'no-referrer';
    if (open && req.headers.origin) { headers['access-control-allow-origin'] = req.headers.origin; headers['access-control-allow-credentials'] = 'true'; }
    res.writeHead(body === undefined ? 404 : 200, headers);
    res.end(body);
  }).listen(0, '127.0.0.1');
  await once(s, 'listening');
  return s;
};
const servers = [await serve(), await serve()], [here, there] = servers.map(s => `http://127.0.0.1:${s.address().port}`);
try {
  if (process.env.COMPARE_CHROMIUM) browser = await chromium.launch({executablePath: process.env.COMPARE_CHROMIUM, args: ['--no-sandbox']});
  else {
    const native = process.env.KS_HOST;
    host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  const LOG = `<script>window.log = []; onerror = (m, file, line, col, e) => { log.push([m.replace(/http:\\S+\\//g, ''), file.split('/').pop(), line]); errors.push(e); return true; }; errors = [];
    addEventListener('unhandledrejection', e => { log.push('unhandled'); e.preventDefault(); })</script>`;
  // Loads a page made of these files and gives what it logged.
  const load = async (html, more = {}) => {
    files = {...more, '/page.html': '<!doctype html><meta charset=utf-8>' + LOG + html};
    asked = [];
    await page.goto(here + '/page.html');
    return page.evaluate(() => new Promise(r => setTimeout(() => r(log), 50)));
  };
  const tag = (src, more = '') => `<script type=module src="${src}" ${more} onload="log.push('load')" onerror="log.push('error')"></script>`;
  const sent = path => asked.find(a => a.path === path);

  check('uninitialized namespace bindings', await load(tag('/early.js'), {
    '/early.js': 'import "./reader.js"; export let x = 1;',
    '/reader.js': `import * as ns from './early.js';
      for (const f of [() => Object.keys(ns), () => Object.hasOwn(ns, 'x'),
          () => Object.prototype.propertyIsEnumerable.call(ns, 'x'),
          () => Object.getOwnPropertyDescriptor(ns, 'x'), () => Object.isSealed(ns),
          () => Object.isFrozen(ns), () => Object.freeze(ns), () => Object.seal(ns)]) {
        try { log.push(String(f())); } catch (e) { log.push(e.name); }
      }`,
  }), [...Array(8).fill('ReferenceError'), 'load']);

  // ECMAScript 10.4.6 sorts all export names as strings. V8 still puts
  // integer names first in numeric order when running the comparison.
  let exportOrder = '10,2,inc,x';
  if (process.env.COMPARE_CHROMIUM) exportOrder = '2,10,inc,x';
  check('namespace keys and live data descriptors', await load(`<script type=module>
    import * as ns from './bindings.js';
    const keys = Reflect.ownKeys(ns);
    const before = Object.getOwnPropertyDescriptor(ns, 'x');
    ns.inc();
    log.push(keys.slice(0, -1).join(), keys.at(-1) === Symbol.toStringTag,
      Object.isExtensible(ns), Object.isSealed(ns), Object.isFrozen(ns),
      before.value, before.writable, before.enumerable, before.configurable,
      Object.getOwnPropertyDescriptor(ns, 'x').value, Reflect.set(ns, 'x', 9),
      Reflect.defineProperty(ns, 'x', {value: 2}), Reflect.defineProperty(ns, 'x', {value: 3}));
    try { Object.freeze(ns); } catch (e) { log.push(e.name); }
    log.push(Object.prototype.__lookupGetter__.call(ns, 'x') === undefined);
    try { Object.prototype.__defineGetter__.call(ns, 'x', () => 3); } catch (e) { log.push(e.name); }
    log.push(ns.x);
  </script>`, {
    '/bindings.js': 'export let x = 1; export function inc() { x++; } export { x as "2", x as "10" };',
  }), [exportOrder, true, false, true, false, 1, true, true, false, 2, false, true, false, 'TypeError', true, 'TypeError', 2]);

  // Reserved words can name exports. Only the local binding must be an identifier.
  const keywords = {'/words.js': 'const x = 7; export { x as \\u006cet, x as default };'};
  check('reserved import and export names', await load(tag('read.js'), {
    ...keywords,
    '/pass.js': 'export { let } from "./words.js";',
    '/read.js': 'import { let as x } from "./pass.js"; export { x as let }; log.push(x)',
  }), [7, 'load']);
  for (const source of [
    'var let', 'import { let } from "./words.js"', 'import let from "./words.js"',
    'import * as let from "./words.js"', 'import { let as eval } from "./words.js"',
    'export { let }', 'export { \\u006cet as x }', 'const x = 1; export { "x" as let }',
  ]) {
    const result = await load(tag('invalid.js'), {...keywords, '/invalid.js': 'log.push("ran"); ' + source});
    check(source, [result[0]?.[0]?.split(':')[0], ...result.slice(1)], ['Uncaught SyntaxError', 'load']);
  }

  // Variables of a loop at the top of a module are new each time round.
  check('closures in loops', await load(`<script type=module>
    const all = []; for (const [k, v] of Object.entries({a: 1, b: 2})) all.push(() => k + v); for (let i = 0; i < 3; i++) all.push(() => i);
    log.push(all.map(f => f()).join());</script>`), ['a1,b2,0,1,2']);

  // What goes wrong, and in which order the page hears of it.
  check('a module that throws', await load(tag('throw.js') + tag('nested.js') + tag('throw.js'), {
    '/throw.js': '\n queueMicrotask(() => log.push("job")); log.push("run"); throw new Error("no");', '/nested.js': 'import "./throw.js"; log.push("never")',
  }), ['run', 'job', ['Uncaught Error: no', 'throw.js', 2], 'load', ['Uncaught Error: no', 'throw.js', 2], 'load', ['Uncaught Error: no', 'throw.js', 2], 'load']);
  check('is one error', await page.evaluate(() => new Set(errors).size), 1);
  const exports = {'/a.js': 'export let a = 1', '/lacks.js': 'import {b} from "./a.js"; log.push("never")', '/stars.js': 'export * from "./a.js"; export * from "./a2.js"',
    '/a2.js': 'export let a = 2', '/both.js': 'import {a} from "./stars.js"', '/x.js': 'export {q} from "./y.js"', '/y.js': 'export {q} from "./x.js"', '/bad.js': 'let a = = 1', '/usesbad.js': 'import "./bad.js"; import "./lacks.js"',
    '/lost.js': 'import "./bad.js"; import "./gone.js"', '/bare.js': 'import "bare"'};
  const names = async src => (await load(tag(src) + tag(src), exports)).map(l => typeof l === 'string' ? l : l[0].split(':')[0]);
  for (const src of ['lacks.js', 'both.js', 'x.js', 'bad.js', 'usesbad.js']) {
    check(`${src} is a syntax error`, await names(src), ['Uncaught SyntaxError', 'load', 'Uncaught SyntaxError', 'load']);
    // Two simultaneous tags can share a pending link. Start a separate
    // attempt after both have finished to distinguish link and parse errors.
    const repeated = await page.evaluate(src => new Promise(resolve => {
      const script = document.createElement('script');
      script.type = 'module';
      script.src = src;
      script.onload = () => resolve([errors.length, errors[0] === errors[2]]);
      script.onerror = () => resolve('fetch failed');
      document.head.append(script);
    }), src);
    check(`${src}: a new one when linking`, repeated, [3, src.includes('bad')]);
  }
  check('a missing file comes first', await names('lost.js'), ['error', 'error']);
  check('a bare name is a type error', await names('bare.js'), ['Uncaught TypeError', 'load', 'Uncaught TypeError', 'load']);
  check('import() of a missing file fails anew each time', await page.evaluate(async () => { const [a, b] = await Promise.all([1, 2].map(() => import('./gone.js').catch(e => e))); return [a.name, a === b]; }), ['TypeError', false]);
  check('load does not wait for a top-level await', await load(tag('wait.js'), {'/wait.js': 'log.push(1); await new Promise(r => setTimeout(r, 5)); log.push(2)'}), [1, 'load', 2]);
  check('an inline module runs in a task', await load(`<script>const s = document.createElement('script'); s.type = 'module'; s.async = true; s.text = "log.push('ran')"; document.head.append(s); log.push('added'); queueMicrotask(() => log.push('job'))</script>`), ['added', 'job', 'ran']);
  check('a name that is not there has a place', await load('<script>\n\n nope()</script><script type=module>\n\n nope</script><script>\n (function () { let a = 1; return a + nope; })()</script>'),
    [['Uncaught ReferenceError: nope is not defined', 'page.html', 4], ['Uncaught ReferenceError: nope is not defined', 'page.html', 7], ['Uncaught ReferenceError: nope is not defined', 'page.html', 6]]);

  // Other sites.
  const run = {'/run.js': 'log.push("ran")', '/dep.js': `import "${there}/open/run.js"`, '/throw.js': 'throw new Error("secret")', '/later.js': 'function later() { nothere }; function sel() { document.querySelector("::!") }', '/data.json': '{"a":[1]}', '/s.css': 'p{color:red}', '/t.txt': 'hi', '/syntax.js': 'let a = ='};
  check('a module needs leave', await load(tag(there + '/run.js') + tag(there + '/open/run.js'), run), ['error', 'ran', 'load']);
  check('a classic script does not, unless it asks', await load(`<script src="${there}/run.js"></script><script crossorigin src="${there}/run.js" onerror="log.push('error')"></script><script crossorigin src="${there}/open/run.js"></script>`, run), ['ran', 'error', 'ran']);
  check('its errors are not told', await load(['throw', 'syntax', 'later'].map(n => `<script src="${there}/${n}.js"></script>`).join('') + '<script>later()</script><script>sel()</script><script src=throw.js></script>', run),
    [...Array(4).fill(['Script error.', '', 0]), ['Uncaught Error: secret', 'throw.js', 1]]);
  check('nor is the error itself', await page.evaluate(() => errors.map(e => e === null)), [true, true, true, true, false]);
  check('unless it has leave', await load(`<script crossorigin src="${there}/open/throw.js"></script>`, run), [['Uncaught Error: secret', 'throw.js', 1]]);
  check('a way round is still another site', await load('<script src=away.js></script>', {...run, away: there + '/throw.js'}), [['Script error.', '', 0]]);

  // Requests.
  await page.context().addCookies([{name: 'c', value: '1', url: here}]);
  const cookies = async more => { await load(tag('dep.js?' + more, more) + tag(there + '/open/a.js', more), {...run, '/a.js': `import "./a2.js"`, '/a2.js': ''}); return [sent('/dep.js?' + more).cookie, sent('/open/run.js').cookie, sent('/open/a2.js').cookie]; };
  check('no credentials for others', await cookies('crossorigin'), ['c=1', null, null]);
  check('unless asked', await cookies('crossorigin=use-credentials'), ['c=1', 'c=1', 'c=1']);
  await load(tag('m.js') + tag('quiet.js') + tag('b.js', 'referrerpolicy=origin') + '<script>import("./dyn.js")</script><script src=cl.js></script>',
    {'/m.js': 'import "./m2.js"; import j from "./data.json" with {type: "json"}; import s from "./s.css" with {type: "css"}; log.push(j.a[0], s.cssRules.length)', '/m2.js': '', '/data.json': run['/data.json'], '/s.css': run['/s.css'],
      '/quiet.js': 'import "./q2.js"', '/q2.js': '', '/b.js': 'import "./b2.js"', '/b2.js': 'import("./b3.js")', '/b3.js': '', '/dyn.js': '', '/cl.js': 'import("./cl2.js")', '/cl2.js': ''});
  check('JSON and CSS', await page.evaluate(() => log.filter(x => typeof x === 'number')), [1, 1]);
  const from = path => sent(path)?.referer?.replace(here, '') ?? null;
  check('referrers', ['/m.js', '/m2.js', '/q2.js', '/b.js', '/b2.js', '/b3.js', '/dyn.js', '/cl2.js'].map(from), ['/page.html', '/m.js', null, '/', '/', '/', '/page.html', '/cl.js']);
  check('what is asked for', ['/m2.js', '/data.json', '/s.css'].map(p => [sent(p).accept.split(',')[0], sent(p).dest]), [['*/*', 'script'], ['application/json', 'json'], ['text/css', 'style']]);
  const hash = text => 'sha256-' + createHash('sha256').update(text).digest('base64');
  check('integrity', await load(tag('run.js', `integrity="${hash('x')}"`) + tag('ok.js', `integrity="${hash('log.push(1)')}"`), {...run, '/ok.js': 'log.push(1)'}), ['error', 1, 'load']);
  check('integrity in an import map', await load(`<script type=importmap>{"integrity":{"./run.js":"${hash('x')}","./ok.js":"${hash('log.push(1)')}"}}</script>` + tag('run.js') + tag('ok.js') + tag('uses.js'), {...run, '/ok.js': 'log.push(1)', '/uses.js': 'import "./run.js"'}), ['error', 1, 'load', 'error']);

  // import() starts from the script that says it, also in code made from text.
  check('import() from a folder', await load('<script>addEventListener("click", () => {})</script><script src=d/one.js></script><script type=module src=d/two.js></script><i id=i onclick="import(\'./w.js\')"></i><script>i.click()</script>', {
    '/d/one.js': 'import("./w.js"); eval("import(\'./w.js?e\')"); Function("import(\'./w.js?f\')")();', '/d/two.js': 'eval("import(\'./w.js?m\')")', '/d/w.js': 'log.push("d" + import.meta.url.split("w.js")[1])', '/w.js': 'log.push("top")',
  }).then(l => l.sort()), ['d', 'd?e', 'd?f', 'd?m', 'top']);

  // The element.
  check('text and supports', await load(`<script>const s = document.createElement('script'); s.append('log.', 'push(1)', document.createElement('b')); s.querySelector('b').append('log.push(2)');
    log.push(s.text, HTMLScriptElement.supports('module'), HTMLScriptElement.supports('text/javascript')); document.head.append(s); s.text = null; log.push(s.text)</script>`), ['log.push(1)', true, false, 1, 'null']);
  check('for and event', await load(`<script for=window event=onload>log.push(1)</script><script for=window event=onclick>log.push(2)</script><script for=x>log.push(3)</script>`), [1, 3]);
  check('a bad URL', await load(`<script src="http://a b/" onerror="log.push('error')"></script><script>log.push('next')</script>`).then(l => l.sort()), ['error', 'next']);

  // Text modules ignore MIME types (including nosniff/non-script/application/wasm)
  // while preserving strict RFC 9112 HTTP/1.1 CR/LF/NUL response header validation.
  const utf8BomSample = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('café 🚀\n', 'utf8')]);
  const utf8LargeBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('café 🚀\n'.repeat(64), 'utf8')]);
  const utf8LargePlain = Buffer.from('śćążź 🚀\n'.repeat(48), 'utf8');
  const wasmBinary = Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
    0x03, 0x02, 0x01, 0x00,
    0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x00,
    0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b,
  ]);
  const makeLargeWasm = invalidUtf8 => {
    const out = [...wasmBinary];
    if (!invalidUtf8) {
      // Three <=104-byte ASCII custom sections keep every byte < 0x80 (>=256B valid UTF-8, no BOM).
      for (let k = 0; k < 3; k++) out.push(0x00, 104, 3, 0x70, 0x61, 0x64, ...new Array(100).fill(0x41));
      return Buffer.from(out);
    }
    const payload = Array.from({ length: 300 }, (_, i) => (i & 1) ? 0x80 : 0xff);
    // Custom section length 304 = 0x130 -> LEB128 [0xb0, 0x02].
    return Buffer.from([...out, 0x00, 0xb0, 0x02, 3, 0x70, 0x61, 0x64, ...payload]);
  };
  const wasmLargeAscii = makeLargeWasm(false);
  const wasmLargeInvalid = makeLargeWasm(true);
  const win1252Js = Buffer.from(`window._tmS = "café"; // ${'x'.repeat(300)}\n`, 'utf8');
  const utf16Js = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`window._tmU16 = "ok"; // ${'a'.repeat(160)}\n`, 'utf16le')]);
  const cssWin1252 = Buffer.from(`@charset "windows-1252";\n/* ${'y'.repeat(300)} */\n.tm-probe::before { content: "café"; }\n`, 'utf8');
  const rawResp = (head, body = Buffer.alloc(0)) => Buffer.concat([Buffer.from(head, 'latin1'), typeof body === 'string' ? Buffer.from(body, 'utf8') : body]);
  let revalCount = 0;
  let mixedRevalCount = 0;
  const rawSockets = new Set();
  const rawServer = createRawServer(socket => {
    rawSockets.add(socket);
    socket.on('close', () => rawSockets.delete(socket));
    let acc = '';
    socket.on('data', chunk => {
      acc += chunk.toString('latin1');
      if (!acc.includes('\r\n\r\n')) return;
      const [reqLine, ...hdrLines] = acc.split('\r\n');
      const path = (/^GET (\S+) /.exec(reqLine)?.[1] ?? '/').split('?')[0];
      const inm = hdrLines.find(l => /^if-none-match:/i.test(l))?.split(':').slice(1).join(':').trim();
      const cors = 'Access-Control-Allow-Origin: *\r\n';
      const byPath = {
        '/tm-page.html': rawResp('HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n', '<!doctype html><meta charset=utf-8><div class=tm-probe></div>'),
        '/tm-worker.js': rawResp('HTTP/1.1 200 OK\r\nContent-Type: text/javascript\r\nConnection: close\r\n\r\n',
          `onmessage = async e => {
            const out = {};
            for (const item of e.data) {
              try {
                if (item.op === 'wasm') {
                  const m = await import(item.url);
                  out[item.key] = { ok: true, value: m.f() };
                } else if (item.op === 'fetchBytes') {
                  const ab = await (await fetch(item.url)).arrayBuffer();
                  const u8 = new Uint8Array(ab);
                  out[item.key] = { ok: true, len: u8.length, head: Array.from(u8.slice(0, 4)) };
                } else {
                  const m = await import(item.url, { with: { type: 'text' } });
                  out[item.key] = { ok: true, value: m.default };
                }
              } catch (err) {
                out[item.key] = { ok: false, name: err?.name || String(err) };
              }
            }
            postMessage(out);
          };`),
        '/tm-no-ct': rawResp(`HTTP/1.1 200 OK\r\n${cors}Connection: close\r\n\r\n`, 'no-ct'),
        '/tm-empty-ct': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: \r\nConnection: close\r\n\r\n`, 'empty-ct'),
        '/tm-nosniff-png': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: image/png\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n`, 'png-text'),
        '/tm-nosniff-csv': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/csv\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n`, 'a,b'),
        '/tm-sep-ct': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: applic"ation/vnd(api)+json\r\nConnection: close\r\n\r\n`, 'sep-ct'),
        '/tm-ctrl-ct': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: applic\x09ation/vnd\x01.api\x7f+json\r\nConnection: close\r\n\r\n`, 'ctrl-ct'),
        '/tm-latin1-ct': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: aplicaci\xf3n/vnd.api+json\r\nConnection: close\r\n\r\n`, 'latin1-ct'),
        '/tm-500': rawResp(`HTTP/1.1 500 Internal Server Error\r\n${cors}Content-Type: application/json\r\nConnection: close\r\n\r\n`, '{"error":500}'),
        '/tm-wasm-small': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nContent-Length: ${utf8BomSample.length}\r\nConnection: close\r\n\r\n`, utf8BomSample),
        '/tm-wasm-empty': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`),
        '/tm-wasm-bom-only': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nContent-Length: 3\r\nConnection: close\r\n\r\n`, Buffer.from([0xef, 0xbb, 0xbf])),
        '/tm-wasm-double-bom': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nContent-Length: 7\r\nConnection: close\r\n\r\n`, Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x61])),
        '/tm-wasm-bad-utf8': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nContent-Length: 4\r\nConnection: close\r\n\r\n`, Buffer.from([0x80, 0xff, 0xc0, 0xaf])),
        '/tm-wasm-large-bom': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nCache-Control: max-age=60\r\nContent-Length: ${utf8LargeBom.length}\r\nConnection: close\r\n\r\n`, utf8LargeBom),
        '/tm-wasm-large-utf8': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nCache-Control: max-age=60\r\nContent-Length: ${utf8LargePlain.length}\r\nConnection: close\r\n\r\n`, utf8LargePlain),
        '/tm-wasm-reval': inm === '"w1"'
          ? rawResp(`HTTP/1.1 304 Not Modified\r\n${cors}ETag: "w1"\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n`)
          : rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nETag: "w1"\r\nCache-Control: no-cache\r\nContent-Length: ${utf8LargeBom.length}\r\nConnection: close\r\n\r\n`, utf8LargeBom),
        '/tm-wasm-dual.wasm': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nCache-Control: max-age=60\r\nContent-Length: ${wasmBinary.length}\r\nConnection: close\r\n\r\n`, wasmBinary),
        '/tm-wasm-large-ascii-tw.wasm': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nCache-Control: max-age=60\r\nContent-Length: ${wasmLargeAscii.length}\r\nConnection: close\r\n\r\n`, wasmLargeAscii),
        '/tm-wasm-large-ascii-wt.wasm': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nCache-Control: max-age=60\r\nContent-Length: ${wasmLargeAscii.length}\r\nConnection: close\r\n\r\n`, wasmLargeAscii),
        '/tm-wasm-large-inv-tw.wasm': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nCache-Control: max-age=60\r\nContent-Length: ${wasmLargeInvalid.length}\r\nConnection: close\r\n\r\n`, wasmLargeInvalid),
        '/tm-wasm-large-inv-wt.wasm': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nCache-Control: max-age=60\r\nContent-Length: ${wasmLargeInvalid.length}\r\nConnection: close\r\n\r\n`, wasmLargeInvalid),
        '/tm-wasm-reval-tw.wasm': inm === '"wt1"'
          ? rawResp(`HTTP/1.1 304 Not Modified\r\n${cors}ETag: "wt1"\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n`)
          : rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nETag: "wt1"\r\nCache-Control: no-cache\r\nContent-Length: ${wasmLargeInvalid.length}\r\nConnection: close\r\n\r\n`, wasmLargeInvalid),
        '/tm-wasm-reval-wt.wasm': inm === '"wt2"'
          ? rawResp(`HTTP/1.1 304 Not Modified\r\n${cors}ETag: "wt2"\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n`)
          : rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/wasm\r\nETag: "wt2"\r\nCache-Control: no-cache\r\nContent-Length: ${wasmLargeAscii.length}\r\nConnection: close\r\n\r\n`, wasmLargeAscii),
        '/tm-win1252-a.js': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/javascript; charset=windows-1252\r\nCache-Control: max-age=60\r\nContent-Length: ${win1252Js.length}\r\nConnection: close\r\n\r\n`, win1252Js),
        '/tm-win1252-b.js': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/javascript; charset=windows-1252\r\nCache-Control: max-age=60\r\nContent-Length: ${win1252Js.length}\r\nConnection: close\r\n\r\n`, win1252Js),
        '/tm-win1252-reval.js': inm === '"r1252"'
          ? rawResp(`HTTP/1.1 304 Not Modified\r\n${cors}ETag: "r1252"\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n`)
          : rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/javascript; charset=windows-1252\r\nETag: "r1252"\r\nCache-Control: no-cache\r\nContent-Length: ${win1252Js.length}\r\nConnection: close\r\n\r\n`, win1252Js),
        '/tm-utf16-a.js': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/javascript\r\nCache-Control: max-age=60\r\nContent-Length: ${utf16Js.length}\r\nConnection: close\r\n\r\n`, utf16Js),
        '/tm-utf16-b.js': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/javascript\r\nCache-Control: max-age=60\r\nContent-Length: ${utf16Js.length}\r\nConnection: close\r\n\r\n`, utf16Js),
        '/tm-css-a.css': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/css\r\nCache-Control: max-age=60\r\nContent-Length: ${cssWin1252.length}\r\nConnection: close\r\n\r\n`, cssWin1252),
        '/tm-css-b.css': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: text/css\r\nCache-Control: max-age=60\r\nContent-Length: ${cssWin1252.length}\r\nConnection: close\r\n\r\n`, cssWin1252),
        '/tm-lf-type': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: applic\nation/vnd.api+json\r\nServer: raw\r\nConnection: close\r\n\r\n`, 'bad'),
        '/tm-cr-type': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: applic\ration/vnd.api+json\r\nServer: raw\r\nConnection: close\r\n\r\n`, 'bad'),
        '/tm-lf-sub': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/vnd\n.api+json\r\nServer: raw\r\nConnection: close\r\n\r\n`, 'bad'),
        '/tm-cr-sub': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: application/vnd\r.api+json\r\nServer: raw\r\nConnection: close\r\n\r\n`, 'bad'),
        '/tm-cr-inject': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: applic\rX-Injected: 1\r\nServer: raw\r\nConnection: close\r\n\r\n`, 'bad'),
        '/tm-nul-ct': rawResp(`HTTP/1.1 200 OK\r\n${cors}Content-Type: applic\x00ation/vnd.api+json\r\nServer: raw\r\nConnection: close\r\n\r\n`, 'bad'),
      };
      if (path === '/tm-wasm-reval') revalCount++;
      if (path === '/tm-win1252-reval.js') mixedRevalCount++;
      socket.end(byPath[path] ?? rawResp('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
    });
  }).listen(0, '127.0.0.1');
  await once(rawServer, 'listening');
  try {
    const rawBase = `http://127.0.0.1:${rawServer.address().port}`;
    await page.goto(rawBase + '/tm-page.html');
    const tmResult = await page.evaluate(async ({ isChromium, wasmInvArr }) => {
      const tryText = async url => {
        try { return { ok: true, value: (await import(url, { with: { type: 'text' } })).default }; }
        catch (err) { return { ok: false, name: err?.name || String(err) }; }
      };
      const loadScript = src => new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('script error'));
        document.head.append(s);
      });
      const loadCss = href => new Promise((resolve, reject) => {
        const l = document.createElement('link');
        l.rel = 'stylesheet';
        l.href = href;
        l.onload = () => resolve(l.sheet.cssRules[0]?.cssText || '');
        l.onerror = () => reject(new Error('css error'));
        document.head.append(l);
      });
      const good = {};
      for (const p of ['/tm-no-ct', '/tm-empty-ct', '/tm-nosniff-png', '/tm-nosniff-csv', '/tm-sep-ct', '/tm-ctrl-ct', '/tm-latin1-ct', '/tm-500']) {
        good[p] = await tryText(p);
      }
      const wasmSmall = await tryText('/tm-wasm-small');
      const wasmEdge = {
        empty: await tryText('/tm-wasm-empty'),
        bomOnly: await tryText('/tm-wasm-bom-only'),
        doubleBom: await tryText('/tm-wasm-double-bom'),
        badUtf8: await tryText('/tm-wasm-bad-utf8'),
      };
      const wasmLargeBom = await tryText('/tm-wasm-large-bom');
      const wasmLargeUtf8 = await tryText('/tm-wasm-large-utf8');
      const wasmReval1 = await tryText('/tm-wasm-reval');
      const wasmDualText = await tryText('/tm-wasm-dual.wasm');
      let wasmDualExec = null;
      let wasmLargeDual = null;
      if (!isChromium) {
        const mod = await import('/tm-wasm-dual.wasm');
        wasmDualExec = mod.f();
        const asciiTwText = (await import('/tm-wasm-large-ascii-tw.wasm', { with: { type: 'text' } })).default;
        const asciiTwExec = (await import('/tm-wasm-large-ascii-tw.wasm')).f();
        const asciiWtExec = (await import('/tm-wasm-large-ascii-wt.wasm')).f();
        const asciiWtText = (await import('/tm-wasm-large-ascii-wt.wasm', { with: { type: 'text' } })).default;
        const invTwText = (await import('/tm-wasm-large-inv-tw.wasm', { with: { type: 'text' } })).default;
        const invTwExec = (await import('/tm-wasm-large-inv-tw.wasm')).f();
        const invWtExec = (await import('/tm-wasm-large-inv-wt.wasm')).f();
        const invWtText = (await import('/tm-wasm-large-inv-wt.wasm', { with: { type: 'text' } })).default;
        const revalTwText = (await import('/tm-wasm-reval-tw.wasm', { with: { type: 'text' } })).default;
        const revalTwExec = (await import('/tm-wasm-reval-tw.wasm')).f();
        const revalWtExec = (await import('/tm-wasm-reval-wt.wasm')).f();
        const revalWtText = (await import('/tm-wasm-reval-wt.wasm', { with: { type: 'text' } })).default;
        wasmLargeDual = [
          asciiTwText.length, asciiTwExec, asciiWtExec, asciiWtText.length,
          invTwText.includes('\uFFFD'), invTwExec, invWtExec, invWtText.includes('\uFFFD'),
          revalTwText.includes('\uFFFD'), revalTwExec, revalWtExec, revalWtText.length,
        ];
      }
      // Mixed-kind HTTP cache isolation: non-UTF-8 <script>/<link rel=stylesheet> vs UTF-8 text modules (>=256B).
      window._tmS = null;
      await loadScript('/tm-win1252-a.js');
      const win1252ScriptFirst = [window._tmS, (await tryText('/tm-win1252-a.js')).value.slice(0, 21)];
      window._tmS = null;
      const win1252TextFirstText = (await tryText('/tm-win1252-b.js')).value.slice(0, 21);
      await loadScript('/tm-win1252-b.js');
      const win1252TextFirst = [win1252TextFirstText, window._tmS];
      window._tmS = null;
      const win1252RevalText = (await tryText('/tm-win1252-reval.js')).value.slice(0, 21);
      await loadScript('/tm-win1252-reval.js');
      const win1252Reval = [win1252RevalText, window._tmS];
      window._tmU16 = null;
      await loadScript('/tm-utf16-a.js');
      const utf16ScriptFirst = [window._tmU16, (await tryText('/tm-utf16-a.js')).value.slice(0, 6)];
      window._tmU16 = null;
      const utf16TextFirstText = (await tryText('/tm-utf16-b.js')).value.slice(0, 6);
      await loadScript('/tm-utf16-b.js');
      const utf16TextFirst = [utf16TextFirstText, window._tmU16];
      const cssRuleA = await loadCss('/tm-css-a.css');
      const cssTextA = (await tryText('/tm-css-a.css')).value.includes('"café"');
      const cssTextB = (await tryText('/tm-css-b.css')).value.includes('"café"');
      const cssRuleB = await loadCss('/tm-css-b.css');
      const mixedCache = {
        win1252ScriptFirst, win1252TextFirst, win1252Reval,
        utf16ScriptFirst, utf16TextFirst,
        cssA: [cssRuleA.includes('cafÃ©'), cssTextA],
        cssB: [cssTextB, cssRuleB.includes('cafÃ©')],
      };

      const dataUrl = 'data:application/wasm;base64,' + btoa('\xef\xbb\xbfcaf\xc3\xa9 \xf0\x9f\x9a\x80\n');
      const dataWasm = await tryText(dataUrl);
      let binStr = '';
      for (const b of wasmInvArr) binStr += String.fromCharCode(b);
      const dataWasmBinUrl = 'data:application/wasm;base64,' + btoa(binStr);
      const dataWasmBin = {
        textHasFffd: (await tryText(dataWasmBinUrl)).value.includes('\uFFFD'),
        exec: isChromium ? 42 : (await import(dataWasmBinUrl)).f(),
        jsonErr: await import(dataWasmBinUrl, { with: { type: 'json' } }).then(() => 'OK', e => e.name),
        cssErr: await import(dataWasmBinUrl, { with: { type: 'css' } }).then(() => 'OK', e => e.name),
      };
      const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x63, 0x61, 0x66, 0xc3, 0xa9, 0x0a]);
      const blobWasmUrl = URL.createObjectURL(new Blob([bomBytes], { type: 'application/wasm' }));
      const blobPlainUrl = URL.createObjectURL(new Blob([bomBytes], { type: 'text/plain' }));
      const blobWasmBinUrl = URL.createObjectURL(new Blob([new Uint8Array(wasmInvArr)], { type: 'application/wasm' }));
      const blobWasmSame = await tryText(blobWasmUrl);
      const bad = {};
      for (const p of ['/tm-lf-type', '/tm-cr-type', '/tm-lf-sub', '/tm-cr-sub', '/tm-cr-inject', '/tm-nul-ct']) {
        bad[p] = await tryText(p);
      }
      const worker = new Worker('/tm-worker.js');
      const workerItems = [
        { key: 'nosniffPng', url: '/tm-nosniff-png' },
        { key: 'latin1Ct', url: '/tm-latin1-ct' },
        { key: 'http500', url: '/tm-500' },
        { key: 'wasmLargeBomCache', url: '/tm-wasm-large-bom' },
        { key: 'wasmLargeUtf8Cache', url: '/tm-wasm-large-utf8' },
        { key: 'wasmReval304', url: '/tm-wasm-reval' },
        { key: 'dataWasm', url: dataUrl },
        { key: 'blobWasmCross', url: blobWasmUrl },
        { key: 'blobPlainCross', url: blobPlainUrl },
        { key: 'blobWasmBomRaw', url: blobWasmUrl, op: 'fetchBytes' },
        { key: 'blobWasmBinText', url: blobWasmBinUrl },
        { key: 'blobWasmBinRaw', url: blobWasmBinUrl, op: 'fetchBytes' },
        ...(isChromium ? [] : [{ key: 'blobWasmBinExec', url: blobWasmBinUrl, op: 'wasm' }]),
        { key: 'lfType', url: '/tm-lf-type' },
        { key: 'crType', url: '/tm-cr-type' },
        { key: 'lfSub', url: '/tm-lf-sub' },
        { key: 'crSub', url: '/tm-cr-sub' },
        { key: 'crInject', url: '/tm-cr-inject' },
        { key: 'nulCt', url: '/tm-nul-ct' },
      ];
      const workerRes = await new Promise((resolve, reject) => {
        worker.onmessage = e => resolve(e.data);
        worker.onerror = e => reject(new Error(e.message || 'worker error'));
        worker.postMessage(workerItems);
      });
      worker.terminate();
      return { good, wasmSmall, wasmEdge, wasmLargeBom, wasmLargeUtf8, wasmReval1, wasmDualText, wasmDualExec, wasmLargeDual, mixedCache, dataWasm, dataWasmBin, blobWasmSame, bad, workerRes };
    }, { isChromium: !!process.env.COMPARE_CHROMIUM, wasmInvArr: Array.from(wasmLargeInvalid) });
    const largeBomWant = 'café 🚀\n'.repeat(64);
    const largeUtf8Want = 'śćążź 🚀\n'.repeat(48);
    check('text-module non-standard & nosniff MIME types', tmResult.good, {
      '/tm-no-ct': { ok: true, value: 'no-ct' },
      '/tm-empty-ct': { ok: true, value: 'empty-ct' },
      '/tm-nosniff-png': { ok: true, value: 'png-text' },
      '/tm-nosniff-csv': { ok: true, value: 'a,b' },
      '/tm-sep-ct': { ok: true, value: 'sep-ct' },
      '/tm-ctrl-ct': { ok: true, value: 'ctrl-ct' },
      '/tm-latin1-ct': { ok: true, value: 'latin1-ct' },
      '/tm-500': { ok: false, name: 'TypeError' },
    });
    check('text-module application/wasm UTF-8 + BOM decoding (small/large/reval/data/blob)', [
      tmResult.wasmSmall,
      tmResult.wasmEdge,
      tmResult.wasmLargeBom.ok && tmResult.wasmLargeBom.value === largeBomWant,
      tmResult.wasmLargeUtf8.ok && tmResult.wasmLargeUtf8.value === largeUtf8Want,
      tmResult.wasmReval1.ok && tmResult.wasmReval1.value === largeBomWant,
      tmResult.wasmDualText.ok && tmResult.wasmDualText.value.startsWith('\0asm\x01\0\0\0'),
      process.env.COMPARE_CHROMIUM ? 42 : tmResult.wasmDualExec,
      process.env.COMPARE_CHROMIUM ? [wasmLargeAscii.length, 42, 42, wasmLargeAscii.length, true, 42, 42, true, true, 42, 42, wasmLargeAscii.length] : tmResult.wasmLargeDual,
      tmResult.dataWasm,
      tmResult.dataWasmBin,
      tmResult.blobWasmSame,
    ], [
      { ok: true, value: 'café 🚀\n' },
      {
        empty: { ok: true, value: '' },
        bomOnly: { ok: true, value: '' },
        doubleBom: { ok: true, value: '\uFEFFa' },
        badUtf8: { ok: true, value: '\uFFFD\uFFFD\uFFFD\uFFFD' },
      },
      true, true, true, true, 42,
      [wasmLargeAscii.length, 42, 42, wasmLargeAscii.length, true, 42, 42, true, true, 42, 42, wasmLargeAscii.length],
      { ok: true, value: 'café 🚀\n' },
      { textHasFffd: true, exec: 42, jsonErr: 'TypeError', cssErr: 'TypeError' },
      { ok: true, value: 'café\n' },
    ]);
    check('mixed-kind HTTP cache isolation (script/stylesheet charsets vs UTF-8 text modules)', [
      tmResult.mixedCache,
      mixedRevalCount,
    ], [
      {
        win1252ScriptFirst: ['cafÃ©', 'window._tmS = "café";'],
        win1252TextFirst: ['window._tmS = "café";', 'cafÃ©'],
        win1252Reval: ['window._tmS = "café";', 'cafÃ©'],
        utf16ScriptFirst: ['ok', '\uFFFD\uFFFDw\0i\0'],
        utf16TextFirst: ['\uFFFD\uFFFDw\0i\0', 'ok'],
        cssA: [true, true],
        cssB: [true, true],
      },
      2,
    ]);
    check('worker text-module MIME, cache hit, 304 revalidation, and cross-engine blob UTF-8/binary', [
      tmResult.workerRes.nosniffPng,
      tmResult.workerRes.latin1Ct,
      tmResult.workerRes.http500,
      tmResult.workerRes.wasmLargeBomCache.ok && tmResult.workerRes.wasmLargeBomCache.value === largeBomWant,
      tmResult.workerRes.wasmLargeUtf8Cache.ok && tmResult.workerRes.wasmLargeUtf8Cache.value === largeUtf8Want,
      tmResult.workerRes.wasmReval304.ok && tmResult.workerRes.wasmReval304.value === largeBomWant,
      revalCount,
      tmResult.workerRes.dataWasm,
      tmResult.workerRes.blobWasmCross,
      tmResult.workerRes.blobPlainCross,
      tmResult.workerRes.blobWasmBomRaw,
      tmResult.workerRes.blobWasmBinText.ok && tmResult.workerRes.blobWasmBinText.value.includes('\uFFFD'),
      tmResult.workerRes.blobWasmBinRaw,
      process.env.COMPARE_CHROMIUM ? { ok: true, value: 42 } : tmResult.workerRes.blobWasmBinExec,
    ], [
      { ok: true, value: 'png-text' }, { ok: true, value: 'latin1-ct' }, { ok: false, name: 'TypeError' },
      true, true, true, 2,
      { ok: true, value: 'café 🚀\n' }, { ok: true, value: 'café\n' }, { ok: true, value: 'café\n' },
      { ok: true, len: 9, head: [0xef, 0xbb, 0xbf, 0x63] },
      true,
      { ok: true, len: wasmLargeInvalid.length, head: [0x00, 0x61, 0x73, 0x6d] },
      { ok: true, value: 42 },
    ]);
    // Strict RFC 9112 HTTP/1.1 bare-CR/LF and NUL rejection (preserved under #95).
    // Chromium's permissive AssembleRawHeaders splits bare CR/LF and drops colonless lines.
    if (!process.env.COMPARE_CHROMIUM) {
      check('strict HTTP/1.1 CR/LF/NUL header rejection (window)', tmResult.bad, {
        '/tm-lf-type': { ok: false, name: 'TypeError' },
        '/tm-cr-type': { ok: false, name: 'TypeError' },
        '/tm-lf-sub': { ok: false, name: 'TypeError' },
        '/tm-cr-sub': { ok: false, name: 'TypeError' },
        '/tm-cr-inject': { ok: false, name: 'TypeError' },
        '/tm-nul-ct': { ok: false, name: 'TypeError' },
      });
      check('strict HTTP/1.1 CR/LF/NUL header rejection (worker)', {
        lfType: tmResult.workerRes.lfType,
        crType: tmResult.workerRes.crType,
        lfSub: tmResult.workerRes.lfSub,
        crSub: tmResult.workerRes.crSub,
        crInject: tmResult.workerRes.crInject,
        nulCt: tmResult.workerRes.nulCt,
      }, {
        lfType: { ok: false, name: 'TypeError' },
        crType: { ok: false, name: 'TypeError' },
        lfSub: { ok: false, name: 'TypeError' },
        crSub: { ok: false, name: 'TypeError' },
        crInject: { ok: false, name: 'TypeError' },
        nulCt: { ok: false, name: 'TypeError' },
      });
    } else {
      check('HTTP/1.1 NUL header rejection (window & worker)', [tmResult.bad['/tm-nul-ct'], tmResult.workerRes.nulCt],
        [{ ok: false, name: 'TypeError' }, { ok: false, name: 'TypeError' }]);
    }
  } finally {
    for (const s of rawSockets) s.destroy();
    rawServer.close();
  }

  console.log(`${passed} passed, ${failed} failed`);
} finally {
  await browser?.close();
  host?.kill();
  for (const s of servers) { s.closeAllConnections(); s.close(); }
}
process.exitCode = failed ? 1 : 0;
