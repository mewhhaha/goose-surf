// An SVG file is bytes, then text, then XML. Whatever way its attributes are
// written they say the same, mistakes are still mistakes, and a large file
// doesn't cost a function call for each of its bytes.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const root = 'xmlns="http://www.w3.org/2000/svg" width="60" height="40"';
const plain = `<svg ${root}><rect width="60" height="40" fill="green"/><path d="M0 0L30 40H0z" fill="#123"/><text x="20" y="30">é😀&lt;</text></svg>`;
// All of these are the same picture.
const same = {
  'byte order mark': '\ufeff' + plain,
  declaration: '<?xml version="1.0" encoding="UTF-8"?>\r\n<!-- c -->' + plain,
  doctype: '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">' + plain,
  quotes: plain.replace(/"/g, "'"),
  space: plain.replace(/ (\w+)="/g, '\r\n\t$1 =\n "').replace(/<\/(\w+)>/g, '</$1 \n>'),
  entities: '<!DOCTYPE svg [<!ENTITY dark "#123"><!ENTITY deep "&dark;">]>' + plain.replace('"#123"', '"&deep;"').replace('green', 'gr&#101;&#x65;n'),
  breaks: plain.replace('M0 0L30', 'M0\t0\nL30'),
};
const broken = ['<svg xmlns="http://www.w3.org/2000/svg" width="6" width="7"/>', `<svg ${root}><g a="<"/></svg>`, `<svg ${root}><g a=1/></svg>`, `<svg ${root}><g a="1"b="2"/></svg>`,
  `<svg ${root}><g a/></svg>`, `<svg ${root}><p:g/></svg>`, `<svg ${root}><g p:a="1"/></svg>`, `<svg ${root}><g></svg>`, `<svg ${root}><g></gg></svg>`, `<svg ${root}><g a="&no;"/></svg>`,
  `<svg ${root} xmlns:p="u" xmlns:q="u"><g p:a="1" q:a="2"/></svg>`, `<svg ${root}><g a="1`, `<svg ${root}></svg><g/>`];
// Much larger than its drawing.
const large = plain.replace('<path', `<!--${'long '.repeat(1600000)}--><path`);

const files = new Map([['/plain', plain], ['/large', large], ...Object.values(same).map((text, i) => [`/same${i}`, text])]);
const server = createServer((request, response) => {
  const text = files.get(request.url);
  response.setHeader('content-type', text === undefined ? 'text/html' : 'image/svg+xml');
  response.end(text ?? '<!doctype html><body style="margin:0">');
}).listen(0, '127.0.0.1');
await once(server, 'listening');

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const tab = await browser.newPage({viewport: {width: 200, height: 100}});
  await tab.goto(`http://127.0.0.1:${server.address().port}/`);
  const show = name => tab.evaluate(async name => {
    const image = new Image();
    document.body.replaceChildren(image);
    return new Promise(done => { image.onload = () => done(true); image.onerror = () => done(false); image.src = name; });
  }, name);
  assert.ok(await show('/plain'));
  const expected = await tab.screenshot();
  let i = 0;
  for (const name of Object.keys(same)) {
    assert.ok(await show(`/same${i++}`), `${name} loads`);
    assert.ok(expected.equals(await tab.screenshot()), `${name} looks the same`);
  }
  // Taken for bytes, the second half of this character is a '<'.
  assert.ok(await show('data:image/svg+xml,' + encodeURIComponent(plain.replace('<text', '<title>🐼</title><text').replace('é😀', ''))), 'a data: URL loads');
  const wrong = await tab.evaluate(all => all.map(text => new DOMParser().parseFromString(text, 'image/svg+xml').querySelector('parsererror')?.textContent), broken);
  broken.forEach((text, i) => assert.match(wrong[i] ?? 'no error', /^error on line 1 at column \d+: /, text));

  const read = await tab.evaluate(() => {
    const attributes = text => {
      const all = [...new DOMParser().parseFromString(text, 'text/xml').documentElement.attributes];
      return all.map(a => [a.name, a.namespaceURI, a.prefix, a.localName, a.value].join('|'));
    };
    return [attributes(`<r xmlns="d" xmlns:p='u' p:a="1" a="2" b='"' c="'" d="" é="ü" xml:lang="en" e="&amp;\t\n"/>`), attributes('<r xmlns:p="u" xmlns:q="v" p:a="1" q:a="2" a="3"/>')];
  });
  const xmlns = 'http://www.w3.org/2000/xmlns/';
  assert.deepEqual(read[0], [`xmlns|${xmlns}||xmlns|d`, `xmlns:p|${xmlns}|xmlns|p|u`, 'p:a|u|p|a|1', 'a|||a|2', 'b|||b|"', "c|||c|'", 'd|||d|', 'é|||é|ü',
    'xml:lang|http://www.w3.org/XML/1998/namespace|xml|lang|en', 'e|||e|&  ']);
  assert.deepEqual(read[1].slice(2), ['p:a|u|p|a|1', 'q:a|v|q|a|2', 'a|||a|3']);

  // Eight million bytes took six seconds, and take a third of one.
  const start = performance.now();
  assert.ok(await show('/large'));
  const took = performance.now() - start;
  assert.ok(took < 3000, `a file of 8 MB took ${took.toFixed()} ms`);
  assert.ok(expected.equals(await tab.screenshot()), 'the large file looks the same');
  console.log(`ok the text of SVG files, 8 MB in ${took.toFixed()} ms`);
} finally {
  server.close();
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
