// An SVG image is UTF-8, or UTF-16 with a byte order mark, whatever its first
// line says.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

// The rectangle is only red where the é of its class is read as one.
const svg = said => `${said && `<?xml version="1.0" encoding="${said}"?>`}<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><style>.\u00e9{fill:red}</style><rect class="\u00e9" width="20" height="10"/></svg>`;
const swapped = text => Buffer.from(text, 'utf16le').swap16();
const files = {
  utf8: [svg('')], 'utf8-said': [svg('UTF-8')], 'utf8-mark': ['\ufeff' + svg('')],
  'utf16le': [Buffer.from('\ufeff' + svg('UTF-16'), 'utf16le')], 'utf16be': [swapped('\ufeff' + svg('UTF-16'))],
  'utf16-unsaid': [Buffer.from('\ufeff' + svg(''), 'utf16le')], 'latin1-untrue': [svg('ISO-8859-1')],
  'utf16-untrue': [svg('UTF-16')],
};
const server = createServer((request, response) => {
  const file = files[request.url.slice(1, -4)];
  response.setHeader('content-type', file ? 'image/svg+xml' : 'text/html');
  response.end(file ? file[0] : '<!doctype html><body>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}/`;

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
  const page = await browser.newPage();
  await page.goto(origin);
  const sizes = await page.evaluate(async names => {
    const out = {};
    for (const name of names) {
      const image = new Image();
      await new Promise(done => { image.onload = image.onerror = done; image.src = '/' + name + '.svg'; });
      const canvas = document.createElement('canvas'), g = canvas.getContext('2d');
      g.drawImage(image, 0, 0);
      out[name] = [image.naturalWidth, image.naturalHeight, ...g.getImageData(5, 5, 1, 1).data.slice(0, 3)].join();
    }
    const bytes = [0xff, 0xfe];
    for (const c of '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>') bytes.push(c.charCodeAt(0), 0);
    const image = new Image();
    image.src = 'data:image/svg+xml;base64,' + btoa(String.fromCharCode(...bytes));
    await image.decode();
    out.data = [image.naturalWidth, image.naturalHeight].join();
    return out;
  }, Object.keys(files));
  assert.deepEqual(sizes, {...Object.fromEntries(Object.keys(files).map(name => [name, '20,10,255,0,0'])), data: '20,10'});
  console.log('ok encodings of SVG files');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  await Promise.race([exited, delay(5000, undefined, {ref: false})]);
  server.close();
}
