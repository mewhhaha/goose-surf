// An SVG image is the same picture in a file and in every kind of data: URL,
// with text outside ASCII too, and whether or not its elements have a prefix.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const SVG = 'http://www.w3.org/2000/svg', size = 'width="60" height="40"';
const drawing = (text, more = '') => `<svg xmlns="${SVG}" ${size}><rect ${size} fill="#cfc"/><text x="2" y="28" font-size="18">${text}</text>${more}</svg>`;
const prefixed = (text, prefix) => text.replace('xmlns=', `xmlns:${prefix}=`).replace(/<(\/?)(?=\w)/g, `<$1${prefix}:`);
const inline = text => 'data:image/svg+xml,' + encodeURIComponent(text);
const escaped = text => [...text].map(c => `&#${c.codePointAt(0)};`).join('');

// What to show, and the file in plain ASCII that looks like it.
const files = new Map(), shown = [];
const file = text => { files.set(`/${files.size}.svg`, text); return `/${files.size - 1}.svg`; };
const same = (name, text, expected) => {
  const like = file(expected);
  shown.push([`${name}, a file`, file(text), like], [`${name}, a data: URL`, inline(text), like],
    [`${name}, as written`, 'data:image/svg+xml;utf8,' + text.replace(/[%#]/g, encodeURIComponent), like],
    [`${name}, base64`, 'data:image/svg+xml;base64,' + Buffer.from(text).toString('base64'), like]);
};
for (const text of ['é±ÿ', 'Ωß', '漢字', '😀', 'aé漢😀']) {
  same(text, drawing(text), drawing(escaped(text)));
  same(`${text} with a prefix`, prefixed(drawing(text), 's'), drawing(escaped(text)));
}
same('a byte order mark', '\ufeff' + prefixed(drawing('a'), 'svg'), drawing('a'));
same('a prefix outside ASCII', prefixed(drawing('a'), 'é'), drawing('a'));
const picture = inner => `<svg xmlns="${SVG}" ${size}><image ${size} href="${inline(inner)}"/></svg>`;
same('a picture inside', picture(drawing('é漢')), drawing(escaped('é漢')));
same('a picture inside, with prefixes', prefixed(picture(prefixed(drawing('é漢'), 't')), 's'), drawing(escaped('é漢')));
const moving = drawing('a', `<rect ${size} fill="red"><set attributeName="fill" to="blue"/></rect>`);
same('an animation', prefixed(moving, 's'), moving);
// Named svg, but of another kind.
const none = [drawing('a').replace(SVG, 'urn:other'), prefixed(drawing('a'), 's').replace(SVG, 'urn:other'), prefixed(drawing('a'), 's').replace(/ xmlns:s="[^"]*"/, '')];

const server = createServer((request, response) => {
  const text = files.get(request.url);
  response.setHeader('content-type', text === undefined ? 'text/html' : 'image/svg+xml');
  response.end(text ?? '<!doctype html><meta charset=utf-8><body style="margin:0">');
}).listen(0, '127.0.0.1');
await once(server, 'listening');

let host, exited, browser;
if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}

try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const tab = await browser.newPage({viewport: {width: 70, height: 50}});
  await tab.goto(`http://127.0.0.1:${server.address().port}/`);
  const show = async url => {
    const loaded = await tab.evaluate(url => {
      const image = new Image();
      document.body.replaceChildren(image);
      return new Promise(done => {
        image.onload = () => done(`${image.naturalWidth} x ${image.naturalHeight}`);
        image.onerror = () => done('error');
        image.src = url;
      });
    }, url);
    return [loaded, await tab.screenshot()];
  };
  const wrong = [];
  for (const [name, url, like] of shown) {
    const [expected, pixels] = await show(like), [loaded, got] = await show(url);
    assert.equal(expected, '60 x 40');
    if (loaded !== expected) wrong.push(`${name}: ${loaded}`);
    else if (!got.equals(pixels)) wrong.push(`${name}: looks different`);
  }
  for (const text of none) if ((await show(inline(text)))[0] !== 'error') wrong.push(`${text}: loads`);
  assert.deepEqual(wrong, []);
  console.log(`ok ${shown.length} SVG images look like their plain files`);
} finally {
  server.close();
  if (host) {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  } else await browser?.close();
}
process.exit();
