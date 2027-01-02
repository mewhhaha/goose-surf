// Print via the ordinary CDP host. Use the same pinned selection, paper,
// page filters and raster comparison for recording and offline re-audit.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { buildIds, gitRev } from './manifest.mjs';
import { attachPrintTestdriver } from './print-testdriver.mjs';

const repo = process.env.WPT_SRC;
assert(repo, 'Set WPT_SRC to the pinned WPT checkout');
const ledger = ['-B', 'tools/print-ledger.py', process.env.WPT_MANIFEST || resolve(repo, 'MANIFEST.json')];
const {rows, pin, version, manifestSha256, paper, dpi} = JSON.parse(
  execFileSync('python3', [...ledger, '--inventory']));
assert.equal(gitRev(repo), pin, 'Use the pinned WPT checkout');
const reference = process.argv.includes('--chromium');
const requested = process.argv.slice(2).filter(arg => arg !== '--chromium');
let selected = rows;
if (requested.length !== 1 || requested[0] !== '--all') {
  selected = rows.filter(r => requested.includes(r.url));
  assert(selected.length && selected.length === requested.length, 'Pass --all or distinct pinned print URLs');
}
const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples') + '/')('playwright-core');
if (process.env.KS_HOST) assert.equal(resolve(process.env.KS_HOST), resolve('out/ks-serve'));
// --chromium prints with the browser that CHROMIUM names, for comparison. It proves nothing of Surf.
if (reference) assert(process.env.CHROMIUM && !process.env.KS_HOST, 'Set CHROMIUM, without KS_HOST');
const identify = () => reference
  ? {gitCommit:gitRev('.'), hostMode:'chromium', chromium:execFileSync(process.env.CHROMIUM, ['--version'], {encoding:'utf8'}).trim()}
  : buildIds({hostPath:process.env.KS_HOST || null});
const build = identify();
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
const tree = git('rev-parse', 'HEAD^{tree}');
function checkSource() {
  assert.equal(gitRev('.'), build.gitCommit);
  assert.equal(git('status', '--porcelain', '--untracked-files=normal'), '', 'Commit changes before recording');
  assert.deepEqual(identify(), build);
}
checkSource();
const directory = mkdtempSync('out/print-wpt-' + build.hostMode + '-');
console.log('Receipt directory', directory);

// Serve only pinned Git blobs. No filesystem mount, proxy, host mapping
// or changes to Surf loading policy. Use two distinct loopback origins for
// the WPT host substitutions, as in page-rules.mjs.
const types = {html:'text/html', xht:'application/xhtml+xml', xhtml:'application/xhtml+xml',
  js:'text/javascript', css:'text/css', ttf:'font/ttf', png:'image/png', gif:'image/gif', svg:'image/svg+xml'};
const documents = new Set(selected.flatMap(r => [r.url, ...r.refs.map(([url]) => url)]));
const cache = new Map();
const server = createServer((req, res) => {
  const path = req.url.split('?', 1)[0];
  const type = types[path.split('.').pop()];
  const port = server.address().port;
  const resource = /^\/(?:fonts|images|common|web-animations)\/|\/(?:support|resources)\//.test(path);
  if ((!documents.has(path) && !resource) || req.method !== 'GET' || !['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host)
      || !/^\/[\w./-]+$/.test(path) || path.includes('..') || typeof type !== 'string')
    return res.writeHead(404).end();
  if (!cache.has(path)) {
    try {
      let bytes = execFileSync('git', ['show', pin + ':' + path.slice(1)], {cwd:repo, maxBuffer:16 << 20});
      if (path.includes('.sub.')) {
        bytes = bytes.toString().replaceAll('{{host}}', 'localhost').replaceAll('{{hosts[alt][www]}}', '127.0.0.1')
          .replaceAll('{{ports[http][0]}}', String(port)).replaceAll('{{location[path]}}', path);
      }
      cache.set(path, bytes);
    } catch { return res.writeHead(404).end(); }
  }
  res.writeHead(200, {'Content-Type':type}).end(cache.get(path));
});

// Manifest v9 omits this printer setting. Accept only the static meta
// declaration in the pinned test's header, before any active content.
// Neither page scripts nor a reference document can configure the printer.
function pinnedInset(url) {
  const bytes = cache.get(url.split('?', 1)[0]);
  if (!bytes?.includes('safe-printable-inset')) return 0;
  for (const line of bytes.toString().split('\n')) {
    const tag = line.trim();
    if (!tag || /^(?:<!doctype html>|<title>[^<]*<\/title>|<link [^<>]*>|<!--.*-->)$/i.test(tag)) continue;
    const match = /^<meta name="safe-printable-inset" content="(\d+(?:\.\d+)?)">$/.exec(tag);
    if (!match) return 0;
    const cm = Number(match[1]);
    if (Number.isFinite(cm)) return cm;
    return 0;
  }
  return 0;
}

async function print(browser, url, path, timeout, { testdriver = false, safePrintableInset } = {}) {
  const page = await browser.newPage();
  const failures = [];
  let td = null;
  // page.evaluate and PDF streaming do not use Playwright's default timeout.
  let expired = false;
  const deadline = setTimeout(() => {
    expired = true;
    page.close().catch(() => {});
  }, timeout);
  try {
    page.setDefaultTimeout(timeout);
    page.on('response', r => {
      if (r.status() >= 400) failures.push(r.status() + ' ' + r.url());
    });
    page.on('requestfailed', r => failures.push(r.url() + ' ' + r.failure()?.errorText));
    if (testdriver) td = await attachPrintTestdriver(page);
    const target = new URL(url, 'http://localhost:' + server.address().port).href;
    const response = await page.goto(target);
    if (url !== 'about:blank') assert.equal(response?.status(), 200);
    assert.equal(page.url(), target);
    if (td) await td.drain();
    // Match WPT's test-wait.js. Some fixtures cannot finish until they
    // receive TestRendered, others remove reftest-wait during font loading.
    const pending = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const root = document.documentElement;
      if (!root.classList.contains('reftest-wait')) return false;
      root.dispatchEvent(new Event('TestRendered', {bubbles:true}));
      return true;
    });
    if (pending) {
      if (td) {
        while (await page.evaluate(() => document.documentElement.classList.contains('reftest-wait'))) {
          await td.drain();
          await new Promise(done => setTimeout(done, 15));
        }
        await td.drain();
      } else {
        await page.waitForFunction(() => !document.documentElement.classList.contains('reftest-wait'));
      }
      await page.evaluate(() => new Promise(done =>
        requestAnimationFrame(() => requestAnimationFrame(done))));
    }
    if (td) {
      await td.drain();
      assert(td.executed > 0, 'No scripted testdriver input executed');
    }
    const inset = safePrintableInset ?? pinnedInset(url);
    let pdf;
    if (inset > 0) {
      // The pinned ledger specifies paper and margins in inches.
      const toInches = value => {
        assert.match(value, /^\d+(?:\.\d+)?in$/);
        return parseFloat(value);
      };
      const session = await page.context().newCDPSession(page);
      try {
        const reply = await session.send('Page.printToPDF', {
          transferMode: 'ReturnAsBase64',
          paperWidth: toInches(paper.width),
          paperHeight: toInches(paper.height),
          marginTop: toInches(paper.margin.top),
          marginRight: toInches(paper.margin.right),
          marginBottom: toInches(paper.margin.bottom),
          marginLeft: toInches(paper.margin.left),
          printBackground: paper.printBackground,
          preferCSSPageSize: paper.preferCSSPageSize,
          safePrintableInset: inset,
        });
        assert(reply.data && !reply.stream, 'Expected inline PDF data for ' + url);
        pdf = Buffer.from(reply.data, 'base64');
      } finally {
        await session.detach();
      }
    } else {
      // Playwright streams Page.printToPDF using the host's normal CDP connection.
      pdf = await page.pdf(paper);
    }
    assert.equal(failures.length, 0, failures.join(', '));
    writeFileSync(path, pdf, {flag:'wx'});
    return inset;
  } catch (error) {
    if (expired) throw Object.assign(Error('Print deadline exceeded for ' + url), {name:'TimeoutError'});
    throw error;
  } finally {
    clearTimeout(deadline);
    await td?.dispose().catch(() => {});
    await page.close().catch(() => {});
  }
}

const errors = {};
let host, browser;
try {
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  if (reference) {
    browser = await chromium.launch({executablePath:process.env.CHROMIUM});
  } else {
    let command = [process.execPath, 'host/ks-serve.mjs'];
    if (process.env.KS_HOST) command = [process.env.KS_HOST];
    host = spawn(command[0], [...command.slice(1), '--port', '0'], {stdio:['ignore', 'pipe', 'inherit']});
    const lines = createInterface({input:host.stdout});
    const first = await lines[Symbol.asyncIterator]().next();
    const endpoint = first.value?.match(/ws:\/\/\S+/)?.[0];
    assert(endpoint, 'No CDP endpoint from Surf');
    browser = await chromium.connectOverCDP(endpoint);
  }
  for (const [i, row] of selected.entries()) {
    if (row.support !== 'supported') continue;
    console.log('Printing', i + 1, row.url);
    let timeout = 10000;
    if (row.meta.timeout === 'long') timeout = 60000;
    const testdriver = row.meta.testdriver === true;
    try {
      const safePrintableInset = await print(browser, row.url, directory + '/' + i + '-test.pdf', timeout, { testdriver });
      for (const [j, [ref]] of row.refs.entries()) {
        await print(browser, ref, directory + '/' + i + '-ref' + j + '.pdf', timeout, { safePrintableInset });
      }
    } catch (e) {
      let status = 'ERROR';
      if (e.name === 'TimeoutError') status = 'TIMEOUT';
      errors[row.url] = {status, reason:e.message.slice(0, 500)};
      console.error(row.url, errors[row.url]);
    }
  }
} finally {
  await browser?.close();
  host?.kill();
  server.close();
}
checkSource();
const capture = {version, pin, manifestSha256, paper, dpi, build, commit:build.gitCommit, tree,
  mode:build.hostMode, run:directory, selection:selected.map(r => r.url), errors};
const result = spawnSync('python3', [...ledger, '--record', directory],
  {input:JSON.stringify(capture), stdio:['pipe', 'inherit', 'inherit']});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
