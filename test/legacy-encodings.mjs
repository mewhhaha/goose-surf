// Scripts, sheets and documents in the encodings from before UTF-8 load
// wherever the browser is started from, and one that can't be decoded ends as
// an error, never as a page that waits. KS_HOST names a native host, which
// Playwright launches as a program; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpSync, mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST && resolve(process.env.KS_HOST);
const nodeHost = resolve('host/ks-serve.mjs');
const folder = mkdtempSync(join(tmpdir(), 'encodings-'));

// The same bytes in each encoding: “…é” as UTF-8, and あ as Shift_JIS.
const latin = s => Buffer.from(s, 'latin1'), UTF8 = '\xe2\x80\xa6\xc3\xa9', KANA = '\x82\xa0';
const WESTERN = '\u00e2\u20ac\u00a6\u00c3\u00a9';
const script = (bytes, type = '') => ({type: 'text/javascript' + type, body: latin(`globalThis.got = [...globalThis.got || [], "${bytes}"];`)});
const sheet = (bytes, type = '') => ({type: 'text/css' + type, body: latin(`p { --got: "${bytes}" }`)});
const page = (head, type = '') => ({type: 'text/html' + type, body: latin('<!DOCTYPE html><title>t</title>' + head + '<p>')});
const files = {
  '/u.js': script(UTF8), '/kana.js': script(KANA), '/kana-header.js': script(KANA, ';charset=shift_jis'),
  '/mark.js': script(UTF8), '/invalid.js': script('a\x85b'), '/u.css': sheet(UTF8), '/kana.css': sheet(KANA, ';charset=shift_jis'),
  '/russian.html': page('', ';charset=windows-1251'),
};
files['/mark.js'].body = Buffer.concat([latin('\xef\xbb\xbf'), files['/mark.js'].body]);
files['/russian.html'].body = latin('<!DOCTYPE html><p>\xcf\xf0\xe8');
const css = 'getComputedStyle(document.querySelector("p")).getPropertyValue("--got")';
const cases = [
  ['a script without a charset', page('<script src=/u.js></script>'), 'got.join()', WESTERN],
  ['deferred', page('<script defer src=/u.js></script>'), 'got.join()', WESTERN],
  ['async', page('<script async src=/u.js></script>'), 'got.join()', WESTERN],
  ['a module', page('<script type=module src=/u.js></script>'), 'got.join()', '\u2026\u00e9'],
  ['a byte order mark', page('<script src=/mark.js></script>'), 'got.join()', '\u2026\u00e9'],
  ['a byte that is no UTF-8', page('<script src=/invalid.js></script>'), 'got.join()', 'a\u2026b'],
  ['the charset of the page', page('<meta charset=shift_jis><script src=/kana.js></script>'), 'got.join()', '\u3042'],
  ['the charset of the element', page('<script charset=shift_jis src=/kana.js></script>'), 'got.join()', '\u3042'],
  ['the charset of the answer, also from the cache',
    page('<meta charset=utf-8>' + '<script src=/kana-header.js></script>'.repeat(2)), 'got.join()', '\u3042,\u3042'],
  ['a style sheet', page('<link rel=stylesheet href=/u.css>'), css, `"${WESTERN}"`],
  ['an imported style sheet', page('<style>@import "/kana.css"</style>'), css, '"\u3042"'],
  ['a document in a frame', page('<iframe src=/russian.html></iframe>'), 'frames[0].document.body.textContent', '\u041f\u0440\u0438'],
];
cases.forEach(([, file], i) => { files['/case' + i] = file; });

const server = createServer((request, response) => {
  const file = files[request.url];
  response.writeHead(file ? 200 : 404, {'content-type': file?.type ?? 'text/plain', 'cache-control': 'max-age=60'});
  response.end(file?.body);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;

let host;
const start = async (program = native) => {
  if (program) return chromium.launch({executablePath: program});
  host = spawn(process.execPath, [nodeHost, '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
  const [line] = await once(host.stdout, 'data');
  return chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
};
// None of the program's files are in the folder it starts in.
process.chdir(folder);
try {
  let browser = await start();
  for (const [i, [name, , expression, expected]] of cases.entries()) {
    const tab = await browser.newPage();
    await tab.goto(base + '/case' + i, {timeout: 5000});
    assert.equal(await tab.evaluate(expression), expected, name);
    await tab.close();
  }
  await browser.close();
  console.log('ok text in older encodings');

  if (native) {
    // Without its tables the browser can't read any of these.
    for (const part of ['ks-serve', 'ks-engine', 'assets'])
      cpSync(join(dirname(native), part), join(folder, part), {recursive: true, filter: from => !from.endsWith('/encoding-indexes.bin')});
    browser = await start(join(folder, 'ks-serve'));
    const tab = await browser.newPage();
    const events = `<script>said = []; for (const type of ['load', 'error']) addEventListener(type, e =>
      said.push(type + ' ' + (e.target.localName ?? 'window')), true)</script>`;
    const kana = files['/kana-header.js']; // larger answers go another way to the page
    files['/large.js'] = {...kana, body: Buffer.concat([kana.body, Buffer.alloc(1000, ' ')])};
    files['/broken'] = page('<meta charset=utf-8>' + events + '<script src=/kana-header.js></script>'.repeat(2)
      + '<script src=/large.js></script><script charset=shift_jis defer src=/kana.js></script><link rel=stylesheet href=/kana.css><iframe src=/russian.html></iframe>');
    await tab.goto(base + '/broken', {timeout: 5000});
    const said = await tab.evaluate('said');
    assert.equal(said.at(-1), 'load window');
    assert.deepEqual(said.filter(x => x.startsWith('error')).sort(), ['error link', ...Array(4).fill('error script')]);
    await assert.rejects(tab.goto(base + '/russian.html', {timeout: 5000}), /ERR_FAILED/);
    await browser.close();
    console.log('ok text that cannot be read is an error');
  }
} finally {
  host?.kill();
  process.chdir(tmpdir());
  rmSync(folder, {recursive: true, force: true});
}
process.exit();
