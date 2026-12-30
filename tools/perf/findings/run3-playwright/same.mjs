// Do two builds answer Playwright the same? Prints a hash of what each build and Chromium say.
//   node same.mjs DIR DIR...
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { page_html } from './cases.mjs';
const { chromium } = createRequire(fileURLToPath(new URL('../../../../examples/package.json', import.meta.url)))('playwright-core');
const extra = `<svg><g><title>t</title><circle r=5 /></g></svg><math><mi>x</mi></math><x-a>custom</x-a><form><input name=tagName><input name=nodeName></form><div id=host></div><template><p>in</p></template><iframe srcdoc="<p>frame"></iframe><details><summary>s</summary>hidden</details><script>host.attachShadow({mode:'open'}).innerHTML='<slot></slot><button>inner</button>';document.querySelector('td').own=1;document.querySelector('th').role='rowheader'</script>`;
for (const dir of [...process.argv.slice(2), '']) {
  const d = resolve(dir), host = dir && spawn(join(d, 'ks-serve'), ['--port', '0', '--engine', join(d, 'ks-engine'), '--assets', join(d, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
  let said = '';
  const browser = dir ? await chromium.connectOverCDP(await new Promise(yes => host.stdout.on('data', x => { const m = /ws:\/\/\S+(?=\s)/.exec(said += x); if (m) yes(m[0]); }))) : await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  const page = await browser.newPage(), out = [];
  await page.setContent(page_html(60) + extra);
  for (let i = 0; i < 4; i++) {
    out.push(await page.locator('body').ariaSnapshot());
    for (const role of ['button', 'cell', 'row', 'textbox', 'img', 'rowheader', 'columnheader']) out.push(await page.getByRole(role).count());
    for (const text of ['Customer 1', 'inner', 'custom', 't', 'frame']) out.push(await page.getByText(text).count());
    // Changes behind the cache: prototypes, own properties, another document.
    out.push(await page.locator('body').evaluate((b, i) => {
      const all = [...b.querySelectorAll('*')], xml = new DOMParser().parseFromString('<a><B/></a>', 'text/xml');
      const said = () => all.map(e => [e.tagName, e.nodeName].map(String).join()).join();
      let changed = said();
      if (i === 1) {
        Object.defineProperty(HTMLTableCellElement.prototype, 'tagName', { configurable: true, get() { return 'changed'; } });
        changed += said();
        delete HTMLTableCellElement.prototype.tagName;
        changed += said();
      }
      if (i === 2) all[3].remove();
      return changed + [...all, ...xml.querySelectorAll('*')].map(e => [e.tagName, e.nodeName, e.nodeType, e.parentElement?.tagName, e.firstChild?.nodeName, e.nextSibling?.nodeName, !!e.shadowRoot, e.assignedSlot === null, e.namespaceURI].map(x => typeof x === 'object' ? 'object' : x).join()).join('\n');
    }, i));
  }
  console.log((dir || 'chromium').padEnd(20), out.map(x => typeof x === 'number' ? x : createHash('md5').update(x).digest('hex').slice(0, 6)).slice(0, 14).join(' '), ' all', createHash('md5').update(JSON.stringify(out)).digest('hex').slice(0, 8));
  await browser.close(); if (host) host.kill();
}
process.exit();
