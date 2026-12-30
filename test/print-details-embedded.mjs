// Regression tests for #520: print layout for <details> fragmentation,
// iframe[srcdoc] relative image URLs, and print-only <object> image/SVG loading.
// Run with KS_HOST= (Node host) or KS_HOST=out/ks-serve (Native host).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { deflateSync } from 'node:zlib';
import { assertSamePages, bands } from './print-fragments.mjs';

const deps = resolve(process.env.KITESURF_TEST_DEPS || 'examples');
const { chromium } = createRequire(deps + '/')('playwright-core');

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const body = Buffer.concat([name, data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

function solidPng(width, height, r, g, b) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = r;
    row[2 + x * 3] = g;
    row[3 + x * 3] = b;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const greenPng = solidPng(100, 50, 0, 255, 0);
const greenSvg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">' +
  '<rect fill="lime" width="100" height="50"/></svg>\n',
);
const paper = {
  width: '5in',
  height: '3in',
  printBackground: true,
  preferCSSPageSize: true,
  margin: { top: '0.5in', right: '0.5in', bottom: '0.5in', left: '0.5in' },
};

const routes = new Map();
const requests = [];
const server = createServer((req, res) => {
  const path = req.url.split('?', 1)[0];
  requests.push(path);
  const entry = routes.get(path);
  if (!entry) return res.writeHead(404).end();
  res.writeHead(200, entry.headers).end(entry.body);
});
routes.set('/images/green-100x50.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
routes.set('/images/green-100x50.svg', { body: greenSvg, headers: { 'Content-Type': 'image/svg+xml' } });

const work = mkdtempSync(join(tmpdir(), 'ks-print-520-'));
let host, browser;

function rasterPdf(name, pdfBytes) {
  const file = join(work, name + '.pdf');
  writeFileSync(file, pdfBytes);
  execFileSync('qpdf', ['--check', file], { stdio: 'ignore' });
  const prefix = join(work, name);
  execFileSync('pdftoppm', ['-r', '96', file, prefix]);
  const files = readdirSync(work)
    .filter(f => f.startsWith(name + '-') && /^\d+\.ppm$/.test(f.slice(name.length + 1)))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  assert(files.length > 0, 'no rendered pages for ' + name);
  return {
    file,
    sheets: files.map(f => readFileSync(join(work, f))),
    text: execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }).trimEnd().split('\f'),
  };
}

function greenBox(ppm) {
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(ppm.toString('ascii', 0, 64));
  assert(header, 'expected P6 PPM');
  const width = Number(header[1]), height = Number(header[2]), offset = header[0].length;
  let minX = width, maxX = -1, minY = height, maxY = -1, count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = offset + (y * width + x) * 3;
      if (ppm[at] === 0 && ppm[at + 1] === 255 && ppm[at + 2] === 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        count++;
      }
    }
  }
  return { minX, maxX, minY, maxY, count };
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;

  const command = process.env.KS_HOST ? [process.env.KS_HOST] : [process.execPath, 'host/ks-serve.mjs'];
  host = spawn(command[0], [...command.slice(1), '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = createInterface({ input: host.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  const endpoint = first.value?.match(/ws:\/\/\S+/)?.[0];
  assert(endpoint, 'no CDP endpoint');
  browser = await chromium.connectOverCDP(endpoint);

  async function printRoute(name, path, html, headers = {}, opts = {}) {
    routes.set(path, { body: html, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    try {
      await page.goto(origin + path);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const screenBefore = opts.checkScreen ? await page.screenshot() : null;
      const beforeRequests = requests.slice();
      const pdf = await page.pdf(paper);
      const rendered = rasterPdf(name, pdf);
      if (opts.printTwice) {
        const second = rasterPdf(name + '-2', await page.pdf(paper));
        assertSamePages(rendered.sheets, second.sheets, name + ' repeat');
      }
      const screenAfter = opts.checkScreen ? await page.screenshot() : null;
      return { ...rendered, screenBefore, screenAfter, beforeRequests, afterRequests: requests.slice(), page };
    } finally {
      await page.close();
    }
  }

  // 1. <details> forced page breaks preserve collapsed top margin of ::details-content children.
  const detailsRef = await printRoute('details-ref', '/details-ref.html', `<!doctype html>
    <body><div><div style="page-break-after: always;">Summary</div><p>This is the details.</p></div></body>`);
  assert.equal(detailsRef.sheets.length, 2, 'details-ref page count');
  assert.equal(detailsRef.text[0].trim(), 'Summary');
  assert.equal(detailsRef.text[1].trim(), 'This is the details.');

  const detailsAfter = await printRoute('details-after', '/details-after.html', `<!doctype html>
    <style>summary { list-style-type: none; }</style>
    <body><details open><summary style="page-break-after: always;">Summary</summary><p>This is the details.</p></details></body>`);
  assertSamePages(detailsRef.sheets, detailsAfter.sheets, 'details page-break-after');

  const detailsBefore = await printRoute('details-before', '/details-before.html', `<!doctype html>
    <style>summary { list-style-type: none; }</style>
    <body><details open><summary>Summary</summary><p style="page-break-before: always;">This is the details.</p></details></body>`);
  assertSamePages(detailsRef.sheets, detailsBefore.sheets, 'details page-break-before');

  const detailsCustomRef = await printRoute('details-custom-ref', '/details-custom-ref.html', `<!doctype html>
    <body><div><div style="page-break-after: always;">Head</div><p style="margin-top: 28px;">Body</p></div></body>`);
  const detailsCustom = await printRoute('details-custom', '/details-custom.html', `<!doctype html>
    <style>summary { list-style-type: none; }</style>
    <body><details open><summary>Head</summary><p style="page-break-before: always; margin-top: 28px;">Body</p></details></body>`);
  assertSamePages(detailsCustomRef.sheets, detailsCustom.sheets, 'details custom margin-top');

  // 2. iframe[srcdoc] relative image URLs (both root-relative and directory-relative)
  // and exact pixel height without Form XObject top-edge rounding drift.
  const srcdocRef = await printRoute('srcdoc-ref', '/images/srcdoc-ref.html', `<!doctype html>
    <style>body { margin: 0 } img { margin: 16px; }</style>
    <img src="/images/green-100x50.png" alt="FAIL">`);
  assert.deepEqual(greenBox(srcdocRef.sheets[0]), { minX: 64, maxX: 163, minY: 64, maxY: 113, count: 5000 });

  const srcdocRoot = await printRoute('srcdoc-root', '/srcdoc-root.html', `<!doctype html>
    <iframe frameborder=0 srcdoc="<img src=/images/green-100x50.png>"></iframe>`);
  assertSamePages(srcdocRef.sheets, srcdocRoot.sheets, 'srcdoc root-relative image');

  const srcdocRel = await printRoute('srcdoc-rel', '/images/srcdoc-rel.html', `<!doctype html>
    <iframe frameborder=0 srcdoc="<img src=green-100x50.png>"></iframe>`);
  assertSamePages(srcdocRef.sheets, srcdocRel.sheets, 'srcdoc directory-relative image');

  for (const offset of [1, 2, 5, 8]) {
    const refOff = await printRoute(`srcdoc-off-ref-${offset}`, `/srcdoc-off-ref-${offset}.html`, `<!doctype html>
      <style>body { margin: 0 } img { display: block; margin-left: 16px; margin-top: ${8 + offset}px; }</style>
      <img src="/images/green-100x50.png">`);
    const testOff = await printRoute(`srcdoc-off-test-${offset}`, `/srcdoc-off-test-${offset}.html`, `<!doctype html>
      <iframe frameborder=0 srcdoc="<style>body{margin:${offset}px 0 0 8px}img{display:block}</style><img src=/images/green-100x50.png>"></iframe>`);
    assertSamePages(refOff.sheets, testOff.sheets, `srcdoc form y-offset ${offset}`);
  }

  // 3. Print-only <object> raster PNG and SVG load on print without displaying on screen.
  const objRef = await printRoute('obj-ref', '/obj-ref.html', `<!doctype html>
    <p>Should print a green rectangle but not display it on screen.</p>
    <img src="/images/green-100x50.png" alt="A green rectangle">`);
  assert.equal(greenBox(objRef.sheets[0]).count, 5000, 'obj-ref green box');

  requests.length = 0;
  const objPng = await printRoute('obj-png', '/obj-png.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } }</style>
    <p>Should print a green rectangle but not display it on screen.</p>
    <div><object class="print-only" data="/images/green-100x50.png" type="image/png"></object></div>`,
    {}, { checkScreen: true, printTwice: true });
  assert(!objPng.beforeRequests.includes('/images/green-100x50.png'), 'print-only PNG fetched on screen');
  assert(objPng.afterRequests.includes('/images/green-100x50.png'), 'print-only PNG fetched for print');
  assert(objPng.screenBefore.equals(objPng.screenAfter), 'print-only PNG altered screen pixels');
  assertSamePages(objRef.sheets, objPng.sheets, 'print-only object PNG');

  requests.length = 0;
  const objSvg = await printRoute('obj-svg', '/obj-svg.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } }</style>
    <p>Should print a green rectangle but not display it on screen.</p>
    <div><object class="print-only" data="/images/green-100x50.svg" type="image/svg+xml"></object></div>`,
    {}, { checkScreen: true, printTwice: true });
  assert(!objSvg.beforeRequests.includes('/images/green-100x50.svg'), 'print-only SVG fetched on screen');
  assert(objSvg.afterRequests.includes('/images/green-100x50.svg'), 'print-only SVG fetched for print');
  assert(objSvg.screenBefore.equals(objSvg.screenAfter), 'print-only SVG altered screen pixels');
  assertSamePages(objRef.sheets, objSvg.sheets, 'print-only object SVG');

  // 4. Negative controls: always-hidden, closed <details>, and CSP object-src 'none' never fetch.
  routes.set('/images/never-hidden.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
  routes.set('/images/never-closed.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
  routes.set('/images/blocked-csp.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
  routes.set('/images/blocked-csp.svg', { body: greenSvg, headers: { 'Content-Type': 'image/svg+xml' } });

  requests.length = 0;
  const negHidden = await printRoute('neg-hidden', '/neg-hidden.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } } #always { display: none; }</style>
    <p>No objects should load.</p>
    <object id="always" data="/images/never-hidden.png" type="image/png" onload="document.body.append('BAD1')"></object>
    <details><summary>Closed</summary><object class="print-only" data="/images/never-closed.png" type="image/png" onload="document.body.append('BAD2')"></object></details>`);
  assert(!negHidden.afterRequests.includes('/images/never-hidden.png'), 'display:none object fetched on print');
  assert(!negHidden.afterRequests.includes('/images/never-closed.png'), 'closed details object fetched on print');
  assert.equal(greenBox(negHidden.sheets[0]).count, 0, 'hidden negative control painted green');
  assert(!negHidden.text[0].includes('BAD'), 'hidden object fired onload');

  requests.length = 0;
  const negCsp = await printRoute('neg-csp', '/neg-csp.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } }</style>
    <p>CSP blocks objects.</p>
    <object class="print-only" data="/images/blocked-csp.png" type="image/png">Fallback PNG</object>
    <object class="print-only" data="/images/blocked-csp.svg" type="image/svg+xml">Fallback SVG</object>`,
    { 'Content-Security-Policy': "object-src 'none'" });
  assert(!negCsp.afterRequests.includes('/images/blocked-csp.png'), 'CSP object-src none leaked PNG');
  assert(!negCsp.afterRequests.includes('/images/blocked-csp.svg'), 'CSP object-src none leaked SVG');
  assert.equal(greenBox(negCsp.sheets[0]).count, 0, 'CSP-blocked object painted green');

  const mode = process.env.KS_HOST ? 'native' : 'node';
  assert.equal(bands(objPng.sheets[0], 70)[0], 480);
  console.log(`print-details-embedded (${mode}): all checks passed`);
} finally {
  await browser?.close();
  host?.kill();
  server.closeAllConnections();
  server.close();
  rmSync(work, { recursive: true, force: true });
}
