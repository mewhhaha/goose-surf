// Regression tests for #520: print layout for <details> fragmentation,
// iframe[srcdoc] relative image URLs, and print-only <object>/<embed> loading.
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
import { deflateSync, inflateSync } from 'node:zlib';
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

// Audit every PDF content stream and Form XObject stream for exact q/Q balance.
function assertBalancedPdfStreams(pdfBytes, label) {
  const latin = pdfBytes.toString('latin1');
  const objRe = /(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
  let checked = 0;
  for (const m of latin.matchAll(objRe)) {
    const body = m[2];
    const streamIdx = body.indexOf('stream\n');
    if (streamIdx < 0) continue;
    const dict = body.slice(0, streamIdx);
    if (/\/Subtype\s*\/Image\b/.test(dict) || /\/ToUnicode\b/.test(dict) || /\/CMap\b/.test(dict)) continue;
    const endIdx = body.lastIndexOf('\nendstream');
    if (endIdx < streamIdx + 7) continue;
    const rawStart = m.index + m[0].indexOf(body) + streamIdx + 7;
    const rawEnd = m.index + m[0].indexOf(body) + endIdx;
    let content = pdfBytes.subarray(rawStart, rawEnd);
    if (/\/Filter\s*\/FlateDecode\b/.test(dict)) {
      content = inflateSync(content);
    }
    const text = content.toString('latin1');
    if (/\/CMapName\b|begincmap\b/.test(text)) continue;
    checked++;
    let depth = 0;
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '%') {
        while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
        continue;
      }
      if (ch === '(') {
        let paren = 1;
        i++;
        while (i < text.length && paren > 0) {
          if (text[i] === '\\') { i += 2; continue; }
          if (text[i] === '(') paren++;
          else if (text[i] === ')') paren--;
          i++;
        }
        continue;
      }
      if (ch === '<') {
        if (text[i + 1] === '<') { i += 2; continue; }
        i++;
        while (i < text.length && text[i] !== '>') i++;
        i++;
        continue;
      }
      if (/[A-Za-z]/.test(ch)) {
        const start = i;
        while (i < text.length && /[A-Za-z0-9*]/.test(text[i])) i++;
        const tok = text.slice(start, i);
        if (tok === 'q') depth++;
        else if (tok === 'Q') {
          depth--;
          assert(depth >= 0, `${label}: negative q/Q depth in obj ${m[1]}`);
        }
        continue;
      }
      i++;
    }
    assert.equal(depth, 0, `${label}: unbalanced q/Q depth (${depth}) in obj ${m[1]}`);
  }
  assert(checked > 0, `${label}: expected at least one content stream`);
}

const greenPng = solidPng(100, 50, 0, 255, 0);
const bluePng = solidPng(40, 20, 0, 0, 255);
const thinVPng = solidPng(1, 50, 0, 255, 0);
const thinHPng = solidPng(50, 1, 0, 255, 0);
const widePng = solidPng(600, 40, 0, 255, 0);
const smallPng = solidPng(20, 10, 0, 255, 0);
const greenSvg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">' +
  '<rect fill="lime" width="100" height="50"/></svg>\n',
);
const blueSvg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">' +
  '<rect fill="blue" width="40" height="20"/></svg>\n',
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
const delayedTimers = new Set();
const openRes = new Set();
const server = createServer((req, res) => {
  const path = req.url.split('?', 1)[0];
  requests.push(path);
  const entry = routes.get(path);
  if (!entry) return res.writeHead(404).end();
  if (typeof entry === 'function') return entry(req, res);
  res.writeHead(entry.status ?? 200, entry.headers).end(entry.body);
});
routes.set('/images/green-100x50.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
routes.set('/images/blue-40x20.png', { body: bluePng, headers: { 'Content-Type': 'image/png' } });
routes.set('/images/thin-1x50.png', { body: thinVPng, headers: { 'Content-Type': 'image/png' } });
routes.set('/images/thin-50x1.png', { body: thinHPng, headers: { 'Content-Type': 'image/png' } });
routes.set('/images/wide-600x40.png', { body: widePng, headers: { 'Content-Type': 'image/png' } });
routes.set('/images/small-20x10.png', { body: smallPng, headers: { 'Content-Type': 'image/png' } });
routes.set('/images/green-100x50.svg', { body: greenSvg, headers: { 'Content-Type': 'image/svg+xml' } });
routes.set('/images/blue-40x20.svg', { body: blueSvg, headers: { 'Content-Type': 'image/svg+xml' } });
routes.set('/images/corrupt.png', { body: Buffer.from('not-a-valid-png'), headers: { 'Content-Type': 'image/png' } });

// Second distinct origin for cross-origin X-Frame-Options: SAMEORIGIN checks.
const farRequests = [];
const farServer = createServer((req, res) => {
  const path = req.url.split('?', 1)[0];
  farRequests.push(path);
  if (path === '/sameorigin.svg') {
    return res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'X-Frame-Options': 'SAMEORIGIN' }).end(greenSvg);
  }
  res.writeHead(404).end();
});

const work = mkdtempSync(join(tmpdir(), 'ks-print-520-'));
let host, browser;

function rasterPdf(name, pdfBytes) {
  const file = join(work, name + '.pdf');
  writeFileSync(file, pdfBytes);
  execFileSync('qpdf', ['--check', file], { stdio: 'ignore' });
  assertBalancedPdfStreams(pdfBytes, name);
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

function colorBox(ppm, tr, tg, tb, tol = 0) {
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(ppm.toString('ascii', 0, 64));
  assert(header, 'expected P6 PPM');
  const width = Number(header[1]), height = Number(header[2]), offset = header[0].length;
  let minX = width, maxX = -1, minY = height, maxY = -1, count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = offset + (y * width + x) * 3;
      if (Math.abs(ppm[at] - tr) <= tol && Math.abs(ppm[at + 1] - tg) <= tol && Math.abs(ppm[at + 2] - tb) <= tol) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        count++;
      }
    }
  }
  return { minX, maxX, minY, maxY, count, width, height };
}

function greenBox(ppm) {
  const { minX, maxX, minY, maxY, count } = colorBox(ppm, 0, 255, 0);
  return { minX, maxX, minY, maxY, count };
}

try {
  server.listen(0, '127.0.0.1');
  farServer.listen(0, '127.0.0.1');
  await Promise.all([once(server, 'listening'), once(farServer, 'listening')]);
  const origin = 'http://127.0.0.1:' + server.address().port;
  const farOrigin = 'http://127.0.0.1:' + farServer.address().port;

  const command = process.env.KS_HOST ? [process.env.KS_HOST] : [process.execPath, 'host/ks-serve.mjs'];
  const env = { ...process.env, KS_FIXTURE_ORIGINS: [origin, farOrigin].join(',') };
  host = spawn(command[0], [...command.slice(1), '--port', '0'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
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
      const pdf = await page.pdf(opts.paper ?? paper);
      const rendered = rasterPdf(name, pdf);
      if (opts.printTwice) {
        const second = rasterPdf(name + '-2', await page.pdf(opts.paper ?? paper));
        assertSamePages(rendered.sheets, second.sheets, name + ' repeat');
      }
      const screenAfter = opts.checkScreen ? await page.screenshot() : null;
      return { ...rendered, screenBefore, screenAfter, beforeRequests, afterRequests: requests.slice() };
    } finally {
      await page.close();
    }
  }

  // 1. <details> forced page breaks preserve collapsed top margin (positive, zero, negative, nested, and table cells).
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

  // Zero margin-top and negative margin-top collapsed through ::details-content and nested blocks.
  const detailsZeroRef = await printRoute('details-zero-ref', '/details-zero-ref.html', `<!doctype html>
    <body><div><div style="page-break-after: always;">Head</div><p style="margin-top: 0;">Zero</p></div></body>`);
  const detailsZero = await printRoute('details-zero', '/details-zero.html', `<!doctype html>
    <style>summary { list-style-type: none; }</style>
    <body><details open><summary style="page-break-after: always;">Head</summary><p style="margin-top: 0;">Zero</p></details></body>`);
  assertSamePages(detailsZeroRef.sheets, detailsZero.sheets, 'details zero margin-top');

  const detailsNegRef = await printRoute('details-neg-ref', '/details-neg-ref.html', `<!doctype html>
    <style>body { margin: 0; }</style>
    <body><div><div style="height: 80px; background: blue; page-break-after: always;"></div><div style="margin-top: -20px; height: 60px; background: lime;"></div></div></body>`);
  const detailsNeg = await printRoute('details-neg', '/details-neg.html', `<!doctype html>
    <style>body { margin: 0; } summary { list-style-type: none; }</style>
    <body><details open><summary style="height: 80px; background: blue; page-break-after: always;"></summary><div style="margin-top: -20px; height: 60px; background: lime;"></div></details></body>`);
  assertSamePages(detailsNegRef.sheets, detailsNeg.sheets, 'details negative margin-top');

  const nestedRef = await printRoute('nested-ref', '/nested-ref.html', `<!doctype html>
    <body><div><div style="page-break-after: always;">Top</div><p style="margin-top: 24px;">Nested</p></div></body>`);
  const nestedBlock = await printRoute('nested-block', '/nested-block.html', `<!doctype html>
    <body><div><div>Top</div><div><div><p style="page-break-before: always; margin-top: 24px;">Nested</p></div></div></div></body>`);
  assertSamePages(nestedRef.sheets, nestedBlock.sheets, 'nested blocks collapsed margin-top');

  // Forced break inside <details> nested inside a table cell (page_cell_flow + laid_top).
  const cellRef = await printRoute('cell-details-ref', '/cell-details-ref.html', `<!doctype html>
    <style>table { border-spacing: 0; } td { padding: 0; }</style>
    <body><table><tr><td><div style="page-break-after: always;">Cell Head</div><p>Cell Body</p></td></tr></table></body>`);
  const cellTest = await printRoute('cell-details', '/cell-details.html', `<!doctype html>
    <style>table { border-spacing: 0; } td { padding: 0; } summary { list-style-type: none; }</style>
    <body><table><tr><td><details open><summary style="page-break-after: always;">Cell Head</summary><p>Cell Body</p></details></td></tr></table></body>`);
  assert.equal(cellTest.sheets.length, 2, 'cell details page count');
  assertSamePages(cellRef.sheets, cellTest.sheets, 'table cell details forced break');

  // 2. iframe[srcdoc] relative image URLs and pdf_image_tile edge cases (1px, 0px, >512px tiled, scaled, rotated).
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

  // Thin 1px images (direct and inside srcdoc Form XObject) must not clip away.
  const thinDirect = await printRoute('thin-direct', '/thin-direct.html', `<!doctype html>
    <style>body { margin: 0; } img { display: block; }</style>
    <img src="/images/thin-1x50.png"><img src="/images/thin-50x1.png">`);
  assert.equal(greenBox(thinDirect.sheets[0]).count, 100, 'direct 1px images must preserve all 100 pixels');

  const thinSrcdoc = await printRoute('thin-srcdoc', '/thin-srcdoc.html', `<!doctype html>
    <style>body { margin: 0; }</style>
    <iframe frameborder=0 srcdoc="<style>body{margin:0}img{display:block}</style><img src=/images/thin-1x50.png><img src=/images/thin-50x1.png>"></iframe>`);
  assert.equal(greenBox(thinSrcdoc.sheets[0]).count, 100, 'srcdoc 1px images must preserve all 100 pixels');

  // Zero-width / zero-height images produce valid PDFs with 0 green pixels.
  const zeroImg = await printRoute('zero-img', '/zero-img.html', `<!doctype html>
    <style>body { margin: 0; }</style>
    <img src="/images/green-100x50.png" style="width:0;height:50px">
    <img src="/images/green-100x50.png" style="width:100px;height:0">
    <img src="/images/green-100x50.png" style="width:0;height:0">`);
  assert.equal(greenBox(zeroImg.sheets[0]).count, 0, 'zero-sized images paint nothing');

  // Large image >512px wide spanning tile boundary must have zero seam at x=512.
  const tiled = await printRoute('tiled-wide', '/tiled-wide.html', `<!doctype html>
    <style>@page { size: 700px 120px; margin: 0; } body { margin: 0; } img { display: block; }</style>
    <img src="/images/wide-600x40.png">`);
  assert.deepEqual(greenBox(tiled.sheets[0]), { minX: 0, maxX: 599, minY: 0, maxY: 39, count: 24000 }, 'tiled 600x40 image has no seam at 512px');

  // Scaled and rotated images.
  const scaled = await printRoute('scaled-img', '/scaled-img.html', `<!doctype html>
    <style>@page { size: 200px 120px; margin: 0; } body { margin: 0; } img { display: block; transform-origin: 0 0; transform: scale(2); }</style>
    <img src="/images/small-20x10.png">`);
  assert.deepEqual(greenBox(scaled.sheets[0]), { minX: 0, maxX: 39, minY: 0, maxY: 19, count: 800 }, '2x scaled image exact bounds');

  const rotated = await printRoute('rotated-img', '/rotated-img.html', `<!doctype html>
    <style>@page { size: 200px 120px; margin: 0; } body { margin: 0; } img { display: block; margin: 30px; transform: rotate(90deg); }</style>
    <img src="/images/small-20x10.png">`);
  assert.equal(greenBox(rotated.sheets[0]).count, 200, '90deg rotated image exact pixel count');

  // 3. Print-only <object> (PNG, SVG, HTML) & <embed> (SVG), mixed visibility, clipping, opacity, transforms, and multi-page offset.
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

  // Print-only HTML <object> and print-only SVG <embed>.
  routes.set('/embedded-doc.html', {
    body: '<!doctype html><style>body{margin:0;background:lime;width:100px;height:50px}</style>',
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
  requests.length = 0;
  const objHtml = await printRoute('obj-html', '/obj-html.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } } object { width: 100px; height: 50px; }</style>
    <p>Should print a green rectangle but not display it on screen.</p>
    <div><object class="print-only" data="/embedded-doc.html" type="text/html"></object></div>`,
    {}, { checkScreen: true, printTwice: true });
  assert(!objHtml.beforeRequests.includes('/embedded-doc.html'), 'print-only HTML object fetched on screen');
  assert(objHtml.afterRequests.includes('/embedded-doc.html'), 'print-only HTML object fetched for print');
  assert(objHtml.screenBefore.equals(objHtml.screenAfter), 'print-only HTML object altered screen pixels');
  assertSamePages(objRef.sheets, objHtml.sheets, 'print-only HTML object');

  requests.length = 0;
  const embedSvg = await printRoute('embed-svg', '/embed-svg.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } }</style>
    <p>Should print a green rectangle but not display it on screen.</p>
    <div><embed class="print-only" src="/images/green-100x50.svg" type="image/svg+xml" width="100" height="50"></div>`,
    {}, { checkScreen: true, printTwice: true });
  assert(!embedSvg.beforeRequests.includes('/images/green-100x50.svg'), 'print-only SVG embed fetched on screen');
  assert(embedSvg.afterRequests.includes('/images/green-100x50.svg'), 'print-only SVG embed fetched for print');
  assert(embedSvg.screenBefore.equals(embedSvg.screenAfter), 'print-only SVG embed altered screen pixels');
  assertSamePages(objRef.sheets, embedSvg.sheets, 'print-only SVG embed');

  // Mixed screen-visible + print-only + screen-only objects on one page.
  const mixed = await printRoute('mixed-vis', '/mixed-vis.html', `<!doctype html>
    <style>
      body { margin: 0; }
      @media not print { .print-only { display: none; } }
      @media print { .screen-only { display: none; } }
      object { display: block; }
    </style>
    <object class="both" data="/images/blue-40x20.svg" type="image/svg+xml"></object>
    <object class="print-only" data="/images/green-100x50.svg" type="image/svg+xml"></object>
    <object class="screen-only" data="/images/green-100x50.png" type="image/png"></object>`,
    {}, { checkScreen: true, printTwice: true });
  assert(mixed.screenBefore.equals(mixed.screenAfter), 'mixed visibility altered screen pixels');
  assert.equal(colorBox(mixed.sheets[0], 0, 0, 255).count, 800, 'mixed screen-visible SVG printed');
  assert.equal(greenBox(mixed.sheets[0]).count, 5000, 'mixed print-only SVG printed, screen-only omitted');

  // Clipped, translucent, transformed, and page-2 <object> Form XObjects.
  const fxObj = await printRoute('fx-object', '/fx-object.html', `<!doctype html>
    <style>
      body { margin: 0; }
      @media not print { .print-only { display: none; } }
      .clip { width: 40px; height: 25px; overflow: hidden; }
      .shift { transform: translate(12px, 8px); }
      .fade { opacity: 0.5; }
    </style>
    <div style="page-break-after: always;">
      <div class="clip"><object class="print-only" data="/images/green-100x50.svg" type="image/svg+xml"></object></div>
      <div class="shift"><object class="print-only fade" data="/images/blue-40x20.svg" type="image/svg+xml"></object></div>
    </div>
    <object class="print-only" data="/images/green-100x50.svg" type="image/svg+xml"></object>`,
    {}, { checkScreen: true, printTwice: true });
  assert.equal(fxObj.sheets.length, 2, 'fx-object page count');
  assert(fxObj.screenBefore.equals(fxObj.screenAfter), 'fx-object altered screen pixels');
  assert.equal(greenBox(fxObj.sheets[0]).count, 1000, 'clipped SVG object painted exact 40x25 area');
  assert.equal(colorBox(fxObj.sheets[0], 128, 128, 255, 3).count, 800, 'translucent transformed blue SVG object painted 40x20');
  assert.deepEqual(greenBox(fxObj.sheets[1]), { minX: 48, maxX: 147, minY: 48, maxY: 97, count: 5000 }, 'page-2 SVG object exact offset');

  // 4. Negative controls & #95 security boundaries.
  routes.set('/images/never-hidden.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
  routes.set('/images/never-closed.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
  routes.set('/images/never-shadow.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
  routes.set('/images/never-canvas.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
  routes.set('/images/blocked-csp.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });
  routes.set('/images/blocked-csp.svg', { body: greenSvg, headers: { 'Content-Type': 'image/svg+xml' } });
  routes.set('/images/denied-xfo.svg', { body: greenSvg, headers: { 'Content-Type': 'image/svg+xml', 'X-Frame-Options': 'DENY' } });
  routes.set('/images/inner-fallback.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } });

  requests.length = 0;
  const negHidden = await printRoute('neg-hidden', '/neg-hidden.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } } #always { display: none; }</style>
    <p>No objects should load.</p>
    <object id="always" data="/images/never-hidden.png" type="image/png" onload="document.body.append('BAD1')"></object>
    <details><summary>Closed</summary><object class="print-only" data="/images/never-closed.png" type="image/png" onload="document.body.append('BAD2')"></object></details>
    <div id="host"><object class="print-only" data="/images/never-shadow.png" type="image/png" onload="document.body.append('BAD3')"></object></div>
    <canvas width="10" height="10"><object class="print-only" data="/images/never-canvas.png" type="image/png" onload="document.body.append('BAD4')"></object></canvas>
    <script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<span>No slot</span>';</script>`);
  assert(!negHidden.afterRequests.includes('/images/never-hidden.png'), 'display:none object fetched on print');
  assert(!negHidden.afterRequests.includes('/images/never-closed.png'), 'closed details object fetched on print');
  assert(!negHidden.afterRequests.includes('/images/never-shadow.png'), 'unslotted shadow child object fetched on print');
  assert(!negHidden.afterRequests.includes('/images/never-canvas.png'), 'canvas fallback object fetched on print');
  assert.equal(greenBox(negHidden.sheets[0]).count, 0, 'hidden negative control painted green');
  assert(!negHidden.text[0].includes('BAD'), 'hidden object fired onload');

  // CSP object-src 'none' blocks both PNG and SVG and reveals fallback text during print.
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
  assert(negCsp.text[0].includes('Fallback PNG'), 'CSP-blocked PNG fallback missing from print: ' + negCsp.text[0]);
  assert(negCsp.text[0].includes('Fallback SVG'), 'CSP-blocked SVG fallback missing from print: ' + negCsp.text[0]);

  // file: scheme, X-Frame-Options: DENY, and cross-origin X-Frame-Options: SAMEORIGIN.
  const negScheme = await printRoute('neg-scheme', '/neg-scheme.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } }</style>
    <object class="print-only" data="file:///etc/passwd" type="text/plain">File Blocked</object>
    <object class="print-only" data="/images/denied-xfo.svg" type="image/svg+xml">XFO Blocked</object>
    <object class="print-only" data="${farOrigin}/sameorigin.svg" type="image/svg+xml">CrossOrigin Blocked</object>`);
  assert.equal(greenBox(negScheme.sheets[0]).count, 0, 'blocked scheme/XFO painted green');
  assert(negScheme.text[0].includes('File Blocked'), 'file: fallback missing');
  assert(negScheme.text[0].includes('XFO Blocked'), 'XFO DENY fallback missing');
  assert(negScheme.text[0].includes('CrossOrigin Blocked'), 'XFO SAMEORIGIN fallback missing');

  // Sandboxed iframe containing a print-only <object> preserves opaque origin isolation.
  routes.set('/sandbox-inner.html', {
    body: `<!doctype html>
      <style>@media not print { .print-only { display: none; } } body { margin: 0; }</style>
      <object class="print-only" data="/images/green-100x50.svg" type="image/svg+xml"></object>
      <script>
        let isolated = false;
        try { parent.document; } catch (e) { isolated = e.name === 'SecurityError'; }
        document.body.append(origin === 'null' && isolated ? 'SANDBOX_OK' : 'SANDBOX_BAD');
      </script>`,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
  const sandboxPrint = await printRoute('sandbox-obj', '/sandbox-obj.html', `<!doctype html>
    <iframe sandbox="allow-scripts" frameborder=0 width="200" height="100" src="/sandbox-inner.html"></iframe>`,
    {}, { checkScreen: true });
  assert(sandboxPrint.screenBefore.equals(sandboxPrint.screenAfter), 'sandbox print altered screen');
  assert(sandboxPrint.text[0].includes('SANDBOX_OK'), 'sandbox isolation preserved');
  assert.equal(greenBox(sandboxPrint.sheets[0]).count, 5000, 'sandbox print-only SVG rendered');

  // Recursive print-only <object> self-inclusion must terminate cleanly.
  const selfHtml = `<!doctype html>
    <style>@media not print { .print-only { display: none; } }</style>
    <p>Self</p>
    <object class="print-only" data="/self-obj.html" type="text/html" width="120" height="60"></object>`;
  const selfPrint = await printRoute('self-obj', '/self-obj.html', selfHtml);
  assert(selfPrint.text[0].includes('Self'), 'recursive self object rendered parent text');

  // Nested print-only <object> where inner enters hiddenObjects BEFORE outer: only outer fetches.
  requests.length = 0;
  const nestedObj = await printRoute('nested-obj', '/nested-obj.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } }</style>
    <div id="mount"></div>
    <script>
      const inner = document.createElement('object');
      inner.className = 'print-only';
      inner.type = 'image/png';
      inner.data = '/images/inner-fallback.png';
      document.getElementById('mount').append(inner);
      const outer = document.createElement('object');
      outer.className = 'print-only';
      outer.type = 'image/png';
      outer.data = '/images/blue-40x20.png';
      outer.append(inner);
      document.getElementById('mount').append(outer);
    </script>`);
  assert(nestedObj.afterRequests.includes('/images/blue-40x20.png'), 'outer object fetched');
  assert(!nestedObj.afterRequests.includes('/images/inner-fallback.png'), 'nested inner fallback object leaked fetch');
  assert.equal(colorBox(nestedObj.sheets[0], 0, 0, 255).count, 800, 'outer object rendered');

  // 5. Error recovery & non-deadlocking lifecycle (invalid paper dims, 404, corrupt PNG, removed mid-load, slow timeout).
  {
    requests.length = 0;
    routes.set('/err-recovery.html', {
      body: `<!doctype html>
        <style>@media not print { .print-only { display: none; } } #never { display: none; }</style>
        <object id="never" data="/images/never-hidden.png" type="image/png"></object>
        <object class="print-only" data="/images/green-100x50.svg" type="image/svg+xml"></object>`,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    try {
      await page.goto(origin + '/err-recovery.html');
      const screenBefore = await page.screenshot();
      const session = await page.context().newCDPSession(page);
      await assert.rejects(session.send('Page.printToPDF', { paperHeight: 0 }), /invalid print dimensions/);
      assert(!requests.includes('/images/never-hidden.png'), 'invalid paperHeight leaked hidden object fetch');
      await assert.rejects(session.send('Page.printToPDF', { paperHeight: 1, marginTop: 0.5, marginBottom: 0.5 }), /content area is empty/);
      assert(!requests.includes('/images/never-hidden.png'), 'empty content area leaked hidden object fetch');
      const ok = rasterPdf('err-recovery', await page.pdf(paper));
      assert.equal(greenBox(ok.sheets[0]).count, 5000, 'print-only SVG still prints after CDP errors');
      assert(screenBefore.equals(await page.screenshot()), 'CDP errors + print altered screen pixels');
      await session.detach();
    } finally {
      await page.close();
    }
  }

  // 404 PNG, 404 SVG, corrupt PNG, mid-load removal, and never-responding slow object must never deadlock.
  routes.set('/images/slow-drop.svg', (_req, res) => {
    openRes.add(res);
    const t = setTimeout(() => {
      delayedTimers.delete(t);
      openRes.delete(res);
      if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(greenSvg);
    }, 300);
    delayedTimers.add(t);
  });
  routes.set('/images/hang-forever.svg', (_req, res) => {
    openRes.add(res);
    res.on('close', () => openRes.delete(res));
  });

  const broken = await printRoute('broken-objs', '/broken-objs.html', `<!doctype html>
    <style>@media not print { .print-only { display: none; } }</style>
    <object class="print-only" data="/images/missing-404.png" type="image/png">Missing PNG</object>
    <object class="print-only" data="/images/missing-404.svg" type="image/svg+xml">Missing SVG</object>
    <object class="print-only" data="/images/corrupt.png" type="image/png">Corrupt PNG</object>`);
  assert(broken.text[0].includes('Missing PNG'), '404 PNG fallback missing');
  assert(broken.text[0].includes('Missing SVG'), '404 SVG fallback missing');
  assert(broken.text[0].includes('Corrupt PNG'), 'corrupt PNG fallback missing');

  // Removed mid-load + hanging print-only object: print must finish cleanly and NOT stall subsequent screen screenshot.
  {
    routes.set('/mid-remove.html', {
      body: `<!doctype html>
        <style>@media not print { .print-only { display: none; } }</style>
        <p>Mid remove</p>
        <object id="drop" class="print-only" data="/images/slow-drop.svg" type="image/svg+xml"></object>
        <object id="hang" class="print-only" data="/images/hang-forever.svg" type="image/svg+xml"></object>`,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    try {
      await page.goto(origin + '/mid-remove.html');
      const printPromise = page.pdf(paper);
      await new Promise(r => setTimeout(r, 60));
      await page.evaluate(() => document.getElementById('drop')?.remove());
      const pdfBytes = await printPromise;
      const rendered = rasterPdf('mid-remove', pdfBytes);
      assert(rendered.text[0].includes('Mid remove'), 'mid-remove PDF rendered text');
      const t0 = performance.now();
      await page.screenshot();
      const elapsed = performance.now() - t0;
      assert(elapsed < 800, `screen screenshot stalled for ${elapsed.toFixed(0)}ms after hanging print object`);
    } finally {
      await page.close();
    }
  }

  const mode = process.env.KS_HOST ? 'native' : 'node';
  assert.equal(bands(objPng.sheets[0], 70)[0], 480);
  console.log(`print-details-embedded (${mode}): all checks passed`);
} finally {
  for (const t of delayedTimers) clearTimeout(t);
  for (const r of openRes) r.destroy();
  await browser?.close();
  host?.kill();
  server.closeAllConnections();
  server.close();
  farServer.closeAllConnections();
  farServer.close();
  rmSync(work, { recursive: true, force: true });
}
