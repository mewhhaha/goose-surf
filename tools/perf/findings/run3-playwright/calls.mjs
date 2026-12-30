// What single DOM reads cost, ns each: in the page's own world, in an isolated world (where Playwright's
// script runs) and there on elements of one kind only. Median of 7.
//   node calls.mjs [--dirs out,out/other] [--no-chromium]
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { page_html } from './cases.mjs';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'examples/package.json')('playwright-core');
const { values: opt } = parseArgs({ options: { dirs: { type: 'string', default: root + 'out' }, 'no-chromium': { type: 'boolean' } } });
const code = (select, reads) => `(() => {
  const all = [...document.querySelectorAll('${select}')], out = {}, valid = 'alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox'.split(' ');
  const cache = new Map(), win = document.defaultView; for (const e of all) cache.set(e, 1);
  const time = (name, f) => { const t = []; for (let r = 0; r < 9; r++) { const s = performance.now(); for (let k = 0; k < 10; k++) for (let i = 0; i < all.length; i++) f(all[i]); t.push((performance.now() - s) * 1e5 / all.length); } out[name] = Math.round(t.slice(2).sort((a, b) => a - b)[3]); };
  let n = 0;
  ${reads.map(([name, body]) => `time(${JSON.stringify(name)}, e => { n += (${body}) ? 1 : 0; });`).join('\n')}
  return out;
})()`;
const reads = [
  ['nothing', '1'], ['tagName', 'e.tagName'], ['nodeName', 'e.nodeName'], ['nodeType', 'e.nodeType'], ['parentElement', 'e.parentElement'],
  ['firstChild', 'e.firstChild'], ['nextSibling', 'e.nextSibling'], ['ownerDocument', 'e.ownerDocument'], ['ownerDocument.defaultView', 'e.ownerDocument.defaultView'],
  ['shadowRoot', 'e.shadowRoot'], ['assignedSlot', 'e.assignedSlot'], ['getAttribute, none', 'e.getAttribute("role")'], ['getAttribute, any name', 'e.getAttribute("aria-label")'],
  ['closest', 'e.closest("table")'], ['checkVisibility', 'e.checkVisibility()'], ['scrollTop', 'e.scrollTop'], ['Map.get(element)', 'cache.get(e)'], ['new Map entry', '(m => m.set(e, 1))(cache)'],
  ['defaultView.getComputedStyle', 'win.getComputedStyle(e)'], ['its display', 'win.getComputedStyle(e).display'], ['getComputedStyle', 'getComputedStyle(e)'], ['getComputedStyle.display', 'getComputedStyle(e).display'], ['getComputedStyle ::before content', 'getComputedStyle(e, "::before").content'],
  ['getBoundingClientRect', 'e.getBoundingClientRect().width'], ['instanceof HTMLInputElement', 'e instanceof HTMLInputElement'], ['ariaLabelledByElements', 'e.ariaLabelledByElements'],
  ['explicit role, as Playwright', '(e.getAttribute("role") || "").toLowerCase().split(" ").map(r => r.trim()).find(r => valid.includes(r)) || null'],
  ['includes in 4 names', '["STYLE", "SCRIPT", "NOSCRIPT", "TEMPLATE"].includes("TD")'],
];
const open = async dir => {
  if (!dir) return { name: 'chromium', browser: await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' }) };
  const d = resolve(dir), host = spawn(join(d, 'ks-serve'), ['--port', '0', '--engine', join(d, 'ks-engine'), '--assets', join(d, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
  let said = '';
  const at = await new Promise(yes => host.stdout.on('data', x => { const m = /ws:\/\/\S+(?=\s)/.exec(said += x); if (m) yes(m[0]); }));
  return { name: dir.split('/').slice(-2).join('/').slice(-8), host, browser: await chromium.connectOverCDP(at) };
};
const all = [], got = {};
for (const d of opt.dirs.split(',')) all.push(await open(d));
if (!opt['no-chromium']) all.push(await open());
for (const b of all) {
  const page = await (await b.browser.newContext()).newPage();
  await page.setContent(page_html(200));
  const cdp = await page.context().newCDPSession(page), { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId: contextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'w' });
  const run = async (select, contextId) => { const r = await cdp.send('Runtime.evaluate', { expression: code(select, reads), returnByValue: true, contextId }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
  got[b.name + ' page'] = await run('body *');
  got[b.name + ' isolated'] = await run('body *', contextId);
  got[b.name + ' only td'] = await run('td', contextId);
}
const cols = Object.keys(got);
console.log(''.padEnd(36), ...cols.map(c => c.padStart(18)));
for (const [k] of reads) console.log(k.padEnd(36), ...cols.map(c => String(got[c][k]).padStart(18)));
for (const b of all) { await b.browser.close().catch(() => {}); b.host?.kill(); }
process.exit();
