// Live end-to-end browser regression test for WPT nested reference chains,
// cycle/incomplete-chain rejection, and per-reference <meta name=fuzzy> ranges.
// Runs on BOTH Node (KS_HOST=) and Native (KS_HOST=out/ks-serve) hosts.
//   KITESURF_SRC=... KS_HOST= node test/wpt-nested-refs.mjs
//   KITESURF_SRC=... KS_HOST=out/ks-serve node test/wpt-nested-refs.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ROOT } from './manifest.mjs';

const upstream = resolve(process.env.KITESURF_SRC ?? '/tmp/ks-upstream/repo');
const nativeHost = process.env.KS_HOST || null;

const pageHtml = ({ links = [], fuzzy = [], body = '', style = '' }) => `<!doctype html>
<html><head><meta charset="utf-8">
${links.map(([rel, href]) => `<link rel="${rel}" href="${href}">`).join('\n')}
${fuzzy.map(content => `<meta name="fuzzy" content="${content}">`).join('\n')}
<style>html,body{margin:0;padding:0;background:white}${style}</style>
</head><body>${body}</body></html>`;

const box = (w, h, color) => `<div style="width:${w}px;height:${h}px;background:${color}"></div>`;

const fixtures = {
  '/svg-fuzzy.svg': `<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml">
    <h:link rel="match" href="svg-ref.svg?q=1#shape"/>
    <h:meta name="fuzzy" content="./svg-ref.svg?q=1#shape:1-5;1-10"/>
    <rect width="2" height="2" fill="#008000"/>
  </svg>`,
  '/svg-ref.svg': `<svg xmlns="http://www.w3.org/2000/svg">
    <rect id="shape" width="2" height="2" fill="#008500"/>
  </svg>`,
  '/nested-missing-negative.html': pageHtml({links:[['match','mid-negative.html']]}),
  '/mid-negative.html': pageHtml({links:[['mismatch','missing-negative.html']]}),
  '/root-error.html': pageHtml({links:[['match','mid-negative.html']]}),
  // 1. Positive depth-2 nested chain (A == B != C, matching #201 pattern).
  '/nested-pass.html': pageHtml({
    links: [['match', '/nested-pass-ref.html']],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  '/nested-pass-ref.html': pageHtml({
    links: [['mismatch', '/nested-pass-notref.html']],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  '/nested-pass-notref.html': pageHtml({
    body: box(100, 100, 'rgb(255, 0, 0)'),
  }),
  // 2. Second test reusing cached nested reference must STILL verify depth-2 link.
  '/nested-pass-cached.html': pageHtml({
    links: [['match', '/nested-pass-ref.html']],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  // 3. Positive depth-3 chain (A == B != C == D).
  '/nested-depth3.html': pageHtml({
    links: [['match', '/nested-d3-mid1.html']],
    body: box(80, 80, 'rgb(0, 128, 0)'),
  }),
  '/nested-d3-mid1.html': pageHtml({
    links: [['mismatch', '/nested-d3-mid2.html']],
    body: box(80, 80, 'rgb(0, 128, 0)'),
  }),
  '/nested-d3-mid2.html': pageHtml({
    links: [['match', '/nested-d3-leaf.html']],
    body: box(80, 80, 'rgb(0, 0, 255)'),
  }),
  '/nested-d3-leaf.html': pageHtml({
    body: box(80, 80, 'rgb(0, 0, 255)'),
  }),
  // 4. Negative control: broken nested match (A == B == C where B != C -> FAIL).
  '/nested-broken-match.html': pageHtml({
    links: [['match', '/nested-broken-mid.html']],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  '/nested-broken-mid.html': pageHtml({
    links: [['match', '/nested-broken-leaf.html']],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  '/nested-broken-leaf.html': pageHtml({
    body: box(100, 100, 'rgb(255, 0, 0)'),
  }),
  // 5. Negative control: broken nested mismatch (A == B != C where B == C -> FAIL).
  '/nested-broken-mismatch.html': pageHtml({
    links: [['match', '/nested-broken-mm-mid.html']],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  '/nested-broken-mm-mid.html': pageHtml({
    links: [['mismatch', '/nested-broken-mm-leaf.html']],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  '/nested-broken-mm-leaf.html': pageHtml({
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  // 6. Negative control: cycle A == B == A -> ERROR.
  '/cycle-a.html': pageHtml({
    links: [['match', '/cycle-b.html']],
    body: box(60, 60, 'rgb(0, 128, 0)'),
  }),
  '/cycle-b.html': pageHtml({
    links: [['match', '/cycle-a.html']],
    body: box(60, 60, 'rgb(0, 128, 0)'),
  }),
  // 7. Negative control: missing 404 target on mismatch -> ERROR (never false PASS).
  '/missing-target-mismatch.html': pageHtml({
    links: [['mismatch', '/does-not-exist-404.html']],
    body: box(60, 60, 'rgb(0, 128, 0)'),
  }),
  // 8. Negative control: missing 404 target at depth 2 -> ERROR retaining d1 link.
  '/nested-missing-target.html': pageHtml({
    links: [['match', '/nested-missing-mid.html']],
    body: box(60, 60, 'rgb(0, 128, 0)'),
  }),
  '/nested-missing-mid.html': pageHtml({
    links: [['match', '/nested-absent-404.html']],
    body: box(60, 60, 'rgb(0, 128, 0)'),
  }),
  // 9. Positive per-reference fuzzy without leaking onto sibling mismatch.
  //    test is 99x100 green; fuzzy-ref is 100x100 green (100px diff, delta=255 -> matches 255;100).
  //    exact-mismatch is 99x100 green with a 10x1 strip of rgb(0, 108, 0) (10px diff, delta=20 ->
  //    would falsely fail mismatch if 0-255;0-100 leaked, but passes with exact tolerance!).
  '/per-ref-fuzzy-isolated.html': pageHtml({
    links: [['match', 'fuzzy-ref-100.html'], ['mismatch', 'near-mismatch.html']],
    fuzzy: ['fuzzy-ref-100.html:0-255;0-100'],
    body: box(99, 100, 'rgb(0, 128, 0)'),
  }),
  '/fuzzy-ref-100.html': pageHtml({
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  '/near-mismatch.html': pageHtml({
    body: `<div style="width:99px;height:100px;background:rgb(0,128,0)"><div style="width:10px;height:1px;background:rgb(0,108,0)"></div></div>`,
  }),
  // 10. Negative control: per-reference fuzzy upper bound exceeded (delta=255 > 128 -> FAIL).
  '/per-ref-fuzzy-exceeded.html': pageHtml({
    links: [['match', 'fuzzy-ref-100.html']],
    fuzzy: ['fuzzy-ref-100.html:128;100'],
    body: box(99, 100, 'rgb(0, 128, 0)'),
  }),
  // 11. Negative control: per-reference fuzzy non-zero lower bound fails byte-equal -> FAIL.
  '/per-ref-fuzzy-lower-bound-fail.html': pageHtml({
    links: [['match', 'fuzzy-ref-100.html']],
    fuzzy: ['fuzzy-ref-100.html:255;100'],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  // 12. Positive per-reference fuzzy zero-diff exemptions (128;0-100 and 0-128;100).
  '/per-ref-fuzzy-zero-px.html': pageHtml({
    links: [['match', 'fuzzy-ref-100.html']],
    fuzzy: ['fuzzy-ref-100.html:128;0-100'],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  '/per-ref-fuzzy-zero-diff.html': pageHtml({
    links: [['match', 'fuzzy-ref-100.html']],
    fuzzy: ['fuzzy-ref-100.html:0-128;100'],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
  // 13. Positive nested reference whose child declares its own per-reference fuzzy.
  '/nested-child-fuzzy.html': pageHtml({
    links: [['match', '/nested-child-fuzzy-mid.html']],
    body: box(99, 100, 'rgb(0, 128, 0)'),
  }),
  '/nested-child-fuzzy-mid.html': pageHtml({
    links: [['match', '/fuzzy-ref-100.html']],
    fuzzy: ['/fuzzy-ref-100.html:255;100'],
    body: box(99, 100, 'rgb(0, 128, 0)'),
  }),
  // 14. Negative control: unmatched per-reference fuzzy target -> ERROR.
  '/per-ref-fuzzy-unmatched.html': pageHtml({
    links: [['match', 'fuzzy-ref-100.html']],
    fuzzy: ['not-declared.html:0-255;0-100'],
    body: box(100, 100, 'rgb(0, 128, 0)'),
  }),
};

const tests = [
  '/svg-fuzzy.svg',
  '/nested-missing-negative.html',
  '/root-error.html',
  '/nested-pass.html',
  '/nested-pass-cached.html',
  '/nested-depth3.html',
  '/nested-broken-match.html',
  '/nested-broken-mismatch.html',
  '/cycle-a.html',
  '/missing-target-mismatch.html',
  '/nested-missing-target.html',
  '/per-ref-fuzzy-isolated.html',
  '/per-ref-fuzzy-exceeded.html',
  '/per-ref-fuzzy-lower-bound-fail.html',
  '/per-ref-fuzzy-zero-px.html',
  '/per-ref-fuzzy-zero-diff.html',
  '/nested-child-fuzzy.html',
  '/per-ref-fuzzy-unmatched.html',
];

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  if (!(path in fixtures)) {
    res.writeHead(404, { 'Content-Type': 'text/html' }).end('<h1>404 Not Found</h1>');
    return;
  }
  let type = 'text/html';
  if (path.endsWith('.svg')) type = 'image/svg+xml';
  let status = 200;
  if (path === '/root-error.html') status = 500;
  res.writeHead(status, { 'Content-Type': type }).end(fixtures[path]);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;

const work = mkdtempSync(join(tmpdir(), 'ks-nested-refs-'));
let host;
try {
  const runner = join(work, 'wpt-exec.mjs');
  copyFileSync(join(upstream, 'scripts', 'wpt-exec.mjs'), runner);
  copyFileSync(join(upstream, 'scripts', 'wpt-testdriver.mjs'), join(work, 'wpt-testdriver.mjs'));
  for (const name of ['wpt-shared.mjs', 'wpt-ref-cache.mjs']) {
    symlinkSync(join(upstream, 'scripts', name), join(work, name));
  }
  symlinkSync(join(ROOT, 'test/wpt-transport.mjs'), join(work, 'wpt-transport.mjs'));
  symlinkSync(join(upstream, 'node_modules'), join(work, 'node_modules'));
  execFileSync('git', ['apply', '--no-index', join(ROOT, 'test/wpt-exec.patch'), join(ROOT, 'test/wpt-testdriver.patch')], { cwd: work });

  const testsFile = join(work, 'tests.json');
  const expectationsFile = join(work, 'expectations.json');
  const reportFile = join(work, 'report.json');
  writeFileSync(testsFile, JSON.stringify(tests));
  writeFileSync(expectationsFile, '{}');

  const cmd = nativeHost || process.execPath;
  const hostArgs = nativeHost ? ['--port', '0'] : [join(ROOT, 'host/ks-serve.mjs'), '--port', '0'];
  host = spawn(cmd, hostArgs, { stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await Promise.race([
    once(host.stdout, 'data'),
    once(host, 'exit').then(([code, sig]) => { throw new Error(`Host exited early: ${sig ?? code}`); }),
  ]);
  const ws = /ws:\S+/.exec(String(line))[0];

  const run = spawn(process.execPath, [
    runner, '--ws', ws, '--base', base, '-j', '1',
    '--tests-file', testsFile, '--expectations', expectationsFile,
    '--json-out', reportFile, '--timeout', '15000', '--no-rerun-crashes',
  ], { stdio: ['ignore', 'ignore', 'inherit'] });
  const [code, sig] = await once(run, 'exit');
  assert(!sig && code <= 1, `Unexpected runner exit: ${sig ?? code}`);

  const raw = JSON.parse(readFileSync(reportFile, 'utf8'));
  const byTest = Object.fromEntries(raw.results.map(r => [r.test, r]));
  assert.equal(raw.results.length, tests.length);

  const expectStatus = {
    '/svg-fuzzy.svg': 'PASS',
    '/nested-missing-negative.html': 'ERROR',
    '/root-error.html': 'ERROR',
    '/nested-pass.html': 'PASS',
    '/nested-pass-cached.html': 'PASS',
    '/nested-depth3.html': 'PASS',
    '/nested-broken-match.html': 'FAIL',
    '/nested-broken-mismatch.html': 'FAIL',
    '/cycle-a.html': 'ERROR',
    '/missing-target-mismatch.html': 'ERROR',
    '/nested-missing-target.html': 'ERROR',
    '/per-ref-fuzzy-isolated.html': 'PASS',
    '/per-ref-fuzzy-exceeded.html': 'FAIL',
    '/per-ref-fuzzy-lower-bound-fail.html': 'FAIL',
    '/per-ref-fuzzy-zero-px.html': 'PASS',
    '/per-ref-fuzzy-zero-diff.html': 'PASS',
    '/nested-child-fuzzy.html': 'PASS',
    '/per-ref-fuzzy-unmatched.html': 'ERROR',
  };
  for (const [id, expected] of Object.entries(expectStatus)) {
    assert.equal(byTest[id]?.actual, expected, `${id}: got ${byTest[id]?.actual} (${byTest[id]?.reason})`);
  }

  assert.match(byTest['/root-error.html'].reason, /HTTP 500/);
  assert.match(byTest['/nested-missing-negative.html'].reftest.comparisons[1].error, /HTTP 404/);
  assert.equal(byTest['/svg-fuzzy.svg'].reftest.comparisons[0].fuzzy.target, base + '/svg-ref.svg?q=1#shape');
  // Verify retained per-link comparison evidence on every category.
  assert.equal(byTest['/nested-pass.html'].reftest.comparisons.length, 2);
  assert.equal(byTest['/nested-pass.html'].reftest.nested, true);
  assert.equal(byTest['/nested-pass-cached.html'].reftest.comparisons.length, 2);
  assert.equal(byTest['/nested-pass-cached.html'].reftest.comparisons[0].refCached, true);
  assert.equal(byTest['/nested-pass-cached.html'].reftest.comparisons[1].depth, 2);
  assert.equal(byTest['/nested-depth3.html'].reftest.comparisons.length, 3);
  assert.equal(byTest['/nested-depth3.html'].reftest.comparisons[2].depth, 3);
  assert.equal(byTest['/nested-broken-match.html'].reftest.comparisons.length, 2);
  assert.equal(byTest['/nested-broken-match.html'].reftest.comparisons[1].match, false);
  assert.equal(byTest['/nested-broken-mismatch.html'].reftest.comparisons.length, 2);
  assert.equal(byTest['/nested-broken-mismatch.html'].reftest.comparisons[1].match, false);
  assert(byTest['/cycle-a.html'].reftest.comparisons.some(c => c.cycle === true));
  assert.match(byTest['/missing-target-mismatch.html'].reason, /HTTP 404/);
  assert.equal(byTest['/nested-missing-target.html'].reftest.comparisons.length, 2);
  assert.match(byTest['/nested-missing-target.html'].reftest.comparisons[1].error, /HTTP 404/);
  assert.equal(byTest['/per-ref-fuzzy-isolated.html'].reftest.comparisons.length, 2);
  assert.equal(byTest['/per-ref-fuzzy-isolated.html'].reftest.comparisons[0].fuzzy.maxPixels, 100);
  assert.equal(byTest['/per-ref-fuzzy-isolated.html'].reftest.comparisons[1].fuzzy, null);
  assert.equal(byTest['/nested-child-fuzzy.html'].reftest.comparisons.length, 2);
  assert.equal(byTest['/nested-child-fuzzy.html'].reftest.comparisons[0].fuzzy, null);
  assert.equal(byTest['/nested-child-fuzzy.html'].reftest.comparisons[1].fuzzy.minDiff, 255);

  const label = nativeHost ? 'native' : 'Node';
  console.log(`WPT nested refs & per-ref fuzzy live browser checks passed (${tests.length}/${tests.length}) on ${label}`);
} finally {
  host?.kill();
  server.close();
  rmSync(work, { recursive: true, force: true });
}
