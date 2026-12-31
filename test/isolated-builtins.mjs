// What a page does to its built-ins stays in the page: scripts of isolated worlds, such as
// Playwright's, still find the originals.
//   [KS_HOST=out/ks-serve | CHROMIUM=path] node test/isolated-builtins.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST, dir = native && resolve(native, '..');
let host, browser;
if (process.env.CHROMIUM) browser = await chromium.launch({ executablePath:process.env.CHROMIUM });
else {
  host = spawn(native ? resolve(native) : process.execPath, [...(native ? ['--engine', join(dir, 'ks-engine'), '--assets', join(dir, 'assets')] : ['host/ks-serve.mjs']), '--port', '0'], { stdio:['ignore', 'pipe', 'inherit'] });
  let output = '';
  browser = await chromium.connectOverCDP(await new Promise(done => host.stdout.on('data', data => {
    const match = /ws:\/\/\S+(?=\s)/.exec(output += data);
    if (match) done(match[0]);
  })));
}

const changes = {
  nothing:'',
  additions:'Array.prototype.first = function() { return this[0]; }; Object.prototype.extend = function() {};',
  includes:'Array.prototype.includes = () => false;',
  find:'Array.prototype.find = function() {};',
  trim:'String.prototype.trim = () => "";',
  get:'Map.prototype.get = () => undefined;',
  getAttribute:'Element.prototype.getAttribute = () => "x";',
};
try {
  for (const [name, change] of Object.entries(changes)) {
    const page = await (await browser.newContext()).newPage();
    page.setDefaultTimeout(5000);
    await page.setContent(`<button aria-label="Save">Save</button><p>hello</p><label>Name <input></label><script>${change}</script>`);
    const found = [];
    for (const locator of [page.getByRole('button', { name:'Save' }), page.getByRole('button', { name:'Nope' }), page.getByText('hello'), page.getByLabel('Name')]) found.push(await locator.count());
    assert.deepEqual(found, [1, 0, 1, 1], name);
    assert.equal(await page.locator('button').isVisible(), true, name);
    assert.match(await page.locator('body').ariaSnapshot(), /^- button "Save"\n- paragraph: hello\n- text: Name\n- textbox "Name"$/, name);

    const cdp = await page.context().newCDPSession(page);
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId:frameTree.frame.id });
    const look = `(() => { const list = [1, 2]; let calls = 0;
      for (let i = 0; i < 500; i++) calls += list.includes(2) + (list.find(x => x === 2) === 2) + (' a '.trim() === 'a') + (new Map([[1, 1]]).get(1) === 1);
      return [calls, document.querySelector('button').getAttribute('aria-label')]; })()`;
    const { result } = await cdp.send('Runtime.evaluate', { expression:look, contextId:executionContextId, returnByValue:true });
    assert.deepEqual(result.value, [2000, 'Save'], name);
    // The page itself keeps its changes.
    if (name === 'includes') assert.equal(await page.evaluate(() => { const own = document.createElement('script'); own.text = 'document.title = [1].includes(1)'; document.head.append(own); return document.title; }), 'false');
    await page.context().close();
  }
  await browser.close();
} finally {
  if (host && host.exitCode === null) host.kill();
}
