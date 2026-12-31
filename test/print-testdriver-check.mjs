// Browser regression tests for print-reftest scripted testdriver actions.
// Runs against either Node (KS_HOST=) or native (KS_HOST=out/ks-serve) host
// over ordinary CDP without requiring an external WPT checkout.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { attachPrintTestdriver, resolveKey } from './print-testdriver.mjs';

// Unit-level key resolution checks (WebDriver PUA + shifted ASCII).
assert.equal(resolveKey('\uE006').key, 'Enter');
assert.equal(resolveKey('\uE006').text, '\r');
assert.equal(resolveKey('\uE004').key, 'Tab');
assert.equal(resolveKey('\uE008').key, 'Shift');
assert.equal(resolveKey('A').shifted, true);
assert.equal(resolveKey('a').code, 'KeyA');
assert.equal(resolveKey('7').code, 'Digit7');

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples') + '/')('playwright-core');
const PAPER = {
  width: '5in',
  height: '3in',
  printBackground: true,
  preferCSSPageSize: true,
  margin: { top: '0.5in', right: '0.5in', bottom: '0.5in', left: '0.5in' },
};

// Minimal faithful subset of WPT resources/testdriver.js for offline checks.
const MINI_TESTDRIVER_JS = `(function() {
  "use strict";
  function getInViewCenterPoint(rect) {
    const left = Math.max(0, rect.left);
    const right = Math.min(window.innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    return [0.5 * (left + right), 0.5 * (top + bottom)];
  }
  window.test_driver = {
    click(element) {
      const rect = element.getClientRects()[0];
      const pt = getInViewCenterPoint(rect);
      return window.test_driver_internal.click(element, { x: pt[0], y: pt[1] });
    },
    send_keys(element, keys) {
      return window.test_driver_internal.send_keys(element, keys);
    },
    action_sequence(actions, context = null) {
      return window.test_driver_internal.action_sequence(actions, context);
    },
    set_test_context(context) {
      if (window.test_driver_internal.set_test_context) {
        window.test_driver_internal.set_test_context(context);
      }
    },
  };
  window.test_driver_internal = {
    in_automation: false,
    click() { return Promise.reject(new Error('unimplemented')); },
    send_keys() { return Promise.reject(new Error('unimplemented')); },
    action_sequence() { return Promise.reject(new Error('unimplemented')); },
    set_permission() { return Promise.reject(new Error('set_permission not implemented')); },
  };
})();`;

const PAGES = {
  '/resources/testdriver.js': { type: 'text/javascript', body: MINI_TESTDRIVER_JS },
  '/resources/testdriver-vendor.js': { type: 'text/javascript', body: '' },
  '/ref-two-pages.html': {
    type: 'text/html',
    body: `<!DOCTYPE html><style>* { margin: 0; padding: 0; } div { height: 180px; }</style><div>page 1</div><div>page 2</div>`,
  },
  '/frame.html': {
    type: 'text/html',
    body: `<!DOCTYPE html><script src="/resources/testdriver.js"></script>
      <style>body{margin:0}button{width:80px;height:40px}</style>
      <button onclick="if (event.isTrusted) this.textContent='trusted'">button</button>`,
  },
  '/parent.html': {
    type: 'text/html',
    body: `<!DOCTYPE html><script src="/resources/testdriver.js"></script>
      <iframe style="margin:100px;border:4px solid;padding:6px" src="/frame.html"></iframe>`,
  },
  // Mirrors WPT /infrastructure/reftest/testdriver-print.html exactly.
  '/click-sync.html': {
    type: 'text/html',
    body: `<!DOCTYPE html>
<html class="reftest-wait">
<script src="/resources/testdriver.js"></script>
<script src="/resources/testdriver-vendor.js"></script>
<style>* { margin: 0; padding: 0; } div { page-break-after: always; }</style>
<button>Add a page</button>
<div>page 1</div>
<script>
  const button = document.querySelector("button");
  button.addEventListener("click", (e) => {
    window.__trustedClick = e.isTrusted;
    button.remove();
    const page2 = document.createElement("div");
    page2.innerText = "page 2";
    document.body.appendChild(page2);
    document.documentElement.classList.remove("reftest-wait");
  });
  test_driver.click(button);
</script>`,
  },
  // Triggers click only after TestRendered fires.
  '/click-on-rendered.html': {
    type: 'text/html',
    body: `<!DOCTYPE html>
<html class="reftest-wait">
<script src="/resources/testdriver.js"></script>
<script src="/resources/testdriver-vendor.js"></script>
<style>* { margin: 0; padding: 0; } div { page-break-after: always; }</style>
<button id="go">Go</button>
<div>page 1</div>
<script>
  const btn = document.getElementById("go");
  btn.addEventListener("click", () => {
    btn.remove();
    const p2 = document.createElement("div");
    p2.textContent = "page 2";
    document.body.appendChild(p2);
    document.documentElement.classList.remove("reftest-wait");
  });
  document.documentElement.addEventListener("TestRendered", () => {
    test_driver.click(btn);
  });
</script>`,
  },
  // Exercises send_keys (typing + Enter \uE006) before printing.
  '/send-keys.html': {
    type: 'text/html',
    body: `<!DOCTYPE html>
<html class="reftest-wait">
<script src="/resources/testdriver.js"></script>
<script src="/resources/testdriver-vendor.js"></script>
<style>* { margin: 0; padding: 0; }</style>
<input id="box" type="text">
<div id="out"></div>
<script>
  const box = document.getElementById("box");
  box.addEventListener("keydown", (e) => {
    if (e.isTrusted && e.key === "Enter") {
      document.getElementById("out").textContent = "TYPED:" + box.value;
      box.remove();
      document.documentElement.classList.remove("reftest-wait");
    }
  });
  test_driver.send_keys(box, "\\uE008h\\uE000i42\\uE006");
</script>`,
  },
  // Exercises action_sequence (element-origin pointer click + Shift+keyDown/keyUp) + unsupported method rejection.
  '/action-sequence.html': {
    type: 'text/html',
    body: `<!DOCTYPE html>
<html class="reftest-wait">
<script src="/resources/testdriver.js"></script>
<script src="/resources/testdriver-vendor.js"></script>
<style>* { margin: 0; padding: 0; } button { width: 80px; height: 30px; }</style>
<button id="target">Click</button>
<input id="in" type="text">
<div id="status"></div>
<script>
  const target = document.getElementById("target");
  const inp = document.getElementById("in");
  let clicked = false;
  target.addEventListener("click", () => { clicked = true; inp.focus(); });
  (async () => {
    window.__inAutomation = window.test_driver_internal.in_automation;
    try {
      await window.test_driver_internal.set_permission();
      window.__unsupportedRejected = false;
    } catch {
      window.__unsupportedRejected = true;
    }
    await test_driver.action_sequence([
      {
        type: "pointer", id: "mouse1", parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", x: 0, y: 0, origin: target },
          { type: "pointerDown", button: 0 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ]);
    await test_driver.action_sequence([
      {
        type: "key", id: "key1",
        actions: [
          { type: "keyDown", value: "\\uE008" },
          { type: "keyDown", value: "a" },
          { type: "keyUp", value: "a" },
          { type: "keyUp", value: "\\uE008" },
          { type: "keyDown", value: "b" },
          { type: "keyUp", value: "b" },
        ],
      },
    ]);
    document.getElementById("status").textContent = (clicked ? "OK:" : "NO:") + inp.value;
    target.remove();
    inp.remove();
    document.documentElement.classList.remove("reftest-wait");
  })();
</script>`,
  },
};

const server = createServer((req, res) => {
  const entry = PAGES[req.url];
  if (!entry) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': entry.type + '; charset=utf-8' }).end(entry.body);
});

async function printPage(browser, url, { testdriver = true } = {}) {
  const page = await browser.newPage();
  let td = null;
  try {
    page.setDefaultTimeout(10000);
    if (testdriver) td = await attachPrintTestdriver(page);
    await page.goto(new URL(url, 'http://127.0.0.1:' + server.address().port).href);
    if (td) await td.drain();
    const pending = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const root = document.documentElement;
      if (!root.classList.contains('reftest-wait')) return false;
      root.dispatchEvent(new Event('TestRendered', { bubbles: true }));
      return true;
    });
    if (pending) {
      const limit = Date.now() + 10000;
      while (await page.evaluate(() => document.documentElement.classList.contains('reftest-wait'))) {
        if (Date.now() > limit) throw new Error('Timed out waiting for reftest-wait on ' + url);
        if (td) await td.drain();
        await new Promise(done => setTimeout(done, 15));
      }
      if (td) await td.drain();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    }
    const meta = await page.evaluate(() => ({
      text: document.body.innerText.trim(),
      trustedClick: window.__trustedClick,
      inAutomation: window.__inAutomation,
      unsupportedRejected: window.__unsupportedRejected,
    }));
    const pdf = await page.pdf(PAPER);
    return { pdf, meta, executed: td ? td.executed : 0 };
  } finally {
    await td?.dispose().catch(() => {});
    await page.close().catch(() => {});
  }
}

function pdfPages(workDir, name, bytes) {
  const file = join(workDir, name + '.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--check', file], { stdio: 'ignore' });
  const count = Number(execFileSync('qpdf', ['--show-npages', file], { encoding: 'utf8' }).trim());
  const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
  return { count, text };
}

const workDir = mkdtempSync(join(tmpdir(), 'ks-print-td-check-'));
let host, browser;
try {
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const command = process.env.KS_HOST ? [process.env.KS_HOST] : [process.execPath, 'host/ks-serve.mjs'];
  host = spawn(command[0], [...command.slice(1), '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = createInterface({ input: host.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  const endpoint = first.value?.match(/ws:\/\/\S+/)?.[0];
  assert(endpoint, 'No CDP endpoint from Surf');
  browser = await chromium.connectOverCDP(endpoint);

  // 1. Synchronous test_driver.click during parse (matches testdriver-print.html).
  const ref = await printPage(browser, '/ref-two-pages.html', { testdriver: false });
  const syncClick = await printPage(browser, '/click-sync.html', { testdriver: true });
  assert.equal(syncClick.meta.trustedClick, true, 'click event must be trusted');
  assert.equal(syncClick.executed, 1, 'expected 1 executed testdriver click');
  assert.deepEqual(syncClick.pdf, ref.pdf);
  const syncPdf = pdfPages(workDir, 'click-sync', syncClick.pdf);
  const refPdf = pdfPages(workDir, 'ref', ref.pdf);
  assert.equal(syncPdf.count, 2, 'click-sync PDF should have 2 pages');
  assert.equal(refPdf.count, 2, 'reference PDF should have 2 pages');
  assert(syncPdf.text.includes('page 1') && syncPdf.text.includes('page 2'), 'missing printed pages');
  assert(!syncPdf.text.includes('Add a page'), 'button must be removed before print');

  // With no automation input the wait marker remains and the second sheet is absent.
  const skipped = await browser.newPage();
  try {
    await skipped.goto(new URL('/click-sync.html', 'http://127.0.0.1:' + server.address().port).href);
    assert(await skipped.evaluate(() => document.documentElement.classList.contains('reftest-wait')));
    const diagnostic = pdfPages(workDir, 'no-click', await skipped.pdf(PAPER));
    assert.equal(diagnostic.count, 1);
    assert(diagnostic.text.includes('Add a page'));
  } finally {
    await skipped.close();
  }

  // 2. test_driver.click triggered on TestRendered.
  const renderedClick = await printPage(browser, '/click-on-rendered.html', { testdriver: true });
  assert.equal(renderedClick.executed, 1, 'expected 1 executed TestRendered click');
  const renderedPdf = pdfPages(workDir, 'click-rendered', renderedClick.pdf);
  assert.equal(renderedPdf.count, 2, 'click-on-rendered PDF should have 2 pages');
  assert(renderedPdf.text.includes('page 2') && !renderedPdf.text.includes('Go'));

  // 3. test_driver.send_keys with printable text + Enter (\uE006).
  const keys = await printPage(browser, '/send-keys.html', { testdriver: true });
  assert.equal(keys.executed, 1, 'expected 1 executed send_keys action');
  assert.equal(keys.meta.text, 'TYPED:Hi42');
  const keysPdf = pdfPages(workDir, 'send-keys', keys.pdf);
  assert.equal(keysPdf.count, 1);
  assert(keysPdf.text.includes('TYPED:Hi42'), 'PDF missing typed output: ' + keysPdf.text);

  // 4. test_driver.action_sequence (element-origin pointer click + Shift+a + b) + unsupported rejection.
  const actions = await printPage(browser, '/action-sequence.html', { testdriver: true });
  assert.equal(actions.meta.inAutomation, true, 'in_automation must be true');
  assert.equal(actions.meta.unsupportedRejected, true, 'unsupported methods must reject');
  assert.equal(actions.executed, 2, 'expected 2 executed action sequences');
  assert.equal(actions.meta.text, 'OK:Ab');
  const actionsPdf = pdfPages(workDir, 'action-seq', actions.pdf);
  assert.equal(actionsPdf.count, 1);
  assert(actionsPdf.text.includes('OK:Ab'), 'PDF missing action_sequence output: ' + actionsPdf.text);

  const url = new URL('/parent.html', 'http://127.0.0.1:' + server.address().port).href;
  const page = await browser.newPage();
  const td = await attachPrintTestdriver(page);
  await page.goto(url);
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<input id="a"><input id="b">');
    test_driver.send_keys(document.querySelector('#a'), 'first');
    test_driver.send_keys(document.querySelector('#b'), 'second');
  });
  await td.drain();
  assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll('input'), el => el.value)),
    ['first', 'second']);
  const frame = page.frames()[1];
  await frame.evaluate(() => {
    test_driver.set_test_context(parent);
    test_driver.click(document.querySelector('button'));
  });
  await td.drain();
  assert.equal(await frame.evaluate(() => document.querySelector('button').textContent), 'trusted');
  await page.evaluate(() => {
    const child = document.querySelector('iframe').contentWindow;
    child.document.querySelector('button').textContent = 'reset';
    test_driver.action_sequence([{ type: 'pointer', id: 'm', actions: [
      { type: 'pointerMove', x: 15, y: 15 }, { type: 'pointerDown', button: 0 },
      { type: 'pointerUp', button: 0 },
    ] }], child);
  });
  await td.drain();
  assert.equal(await frame.evaluate(() => document.querySelector('button').textContent), 'trusted');
  assert.equal(td.executed, 4);
  assert.throws(() => resolveKey('invalid'));
  await assert.rejects(page.evaluate(() => test_driver.set_test_context({})), /Invalid test context/);

  // The host and the child use different loopback origins here.
  const cross = new URL('/frame.html', url);
  cross.hostname = 'localhost';
  await frame.goto(cross.href);
  await assert.rejects(frame.evaluate(() => test_driver.set_test_context(parent)));
  await assert.rejects(frame.evaluate(() => test_driver.click(document.querySelector('button'))));
  assert.equal(td.executed, 4);

  await page.evaluate(() => {
    window.rejected = 0;
    test_driver.action_sequence([{ type: 'key', id: 'k', actions: [{ type: 'bad' }] }])
      .catch(() => { window.rejected++; });
    test_driver.send_keys(document.querySelector('#a'), 'never')
      .catch(() => { window.rejected++; });
  });
  await assert.rejects(td.drain(), /Unsupported action/);
  assert.equal(await page.evaluate(() => window.rejected), 2);
  assert.equal(await page.evaluate(() => document.querySelector('#a').value), 'first');
  await td.dispose();
  await page.goto(url);
  assert.equal(await page.evaluate(() => test_driver_internal.in_automation), false);

  const slow = await attachPrintTestdriver(page);
  await page.goto(url);
  await page.evaluate(() => {
    test_driver.action_sequence([{ type: 'none', id: 'wait', actions: [{ type: 'pause', duration: 60000 }] }]);
  });
  const pending = slow.drain().catch(() => {});
  await page.close();
  await pending;
  await slow.dispose();
  assert.equal(slow.executed, 0);
  const label = process.env.KS_HOST ? 'native' : 'node';
  console.log(`print-testdriver-check (${label}): scripted print, frame, rejection and teardown checks passed`);
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  server.close();
  rmSync(workDir, { recursive: true, force: true });
}
