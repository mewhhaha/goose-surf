// Opens the build in out/ (BUILD=dir picks another) or, with --chromium, Chromium (CHROMIUM=path).
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
export async function open() {
  if (process.argv.includes('--chromium')) {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
    return { context: await browser.newContext(), close: () => browser.close() };
  }
  const out = resolve(process.env.BUILD ?? join(root, 'out'));
  const host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  const url = await new Promise((done, fail) => {
    host.on('exit', () => fail(new Error('ks-serve did not start')));
    host.stdout.on('data', d => { text += d; const m = text.match(/ws:\S+/); if (m) done(m[0]); });
  });
  const browser = await chromium.connectOverCDP(url);
  return { context: browser.contexts()[0] ?? await browser.newContext(), close: async () => { await browser.close(); host.kill(); } };
}
