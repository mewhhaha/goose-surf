// Preloaded into comp0's Vitest (NODE_OPTIONS=--import) by tools/bench-comp0.mjs.
// Selects the browser behind `chromium.launch` without changing comp0:
// BENCH_BROWSER=chromium starts CHROMIUM, goose the ks-serve of KS_* and baseline that of BASE_*.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const env = process.env;

// Playwright as comp0's packages resolve it, so a patch reaches Vitest's provider.
export function comp0Playwright(root) {
  const provider = realpathSync(join(root, 'node_modules/@vitest/browser-playwright/package.json'));
  return createRequire(provider)('playwright').chromium;
}

export async function startSurf(chromium, kind = 'goose') {
  const build = kind === 'baseline' ? 'BASE' : 'KS';
  const host = spawn(env[build + '_HOST'], ['--port', '0', '--engine', env[build + '_ENGINE'], '--assets', env[build + '_ASSETS']],
                     {stdio:['ignore', 'pipe', 'inherit']});
  const stop = () => { process.off('exit', stop); if (host.exitCode === null) host.kill(); };
  process.on('exit', stop);
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let text = '';
      host.once('error', reject);
      host.once('exit', code => reject(Error(`ks-serve exited with ${code} ${text}`)));
      host.stdout.on('data', data => {
        text += data;
        const match = /ws:\/\/\S+(?=\s)/.exec(text);
        if (match) resolve(match[0]);
      });
    });
    const browser = await chromium.connectOverCDP(endpoint);
    browser.once('disconnected', stop);
    return {browser, stop};
  } catch (e) { stop(); throw e; }
}

export function startChromium(chromium, options = {}) {
  return chromium.launch({...options, executablePath:env.CHROMIUM});
}

if (env.BENCH_BROWSER) {
  const chromium = comp0Playwright(env.COMP0);
  const launch = chromium.launch.bind(chromium);
  chromium.launch = env.BENCH_BROWSER === 'chromium' ? options => launch({...options, executablePath:env.CHROMIUM})
    : async () => (await startSurf(chromium, env.BENCH_BROWSER)).browser;
}
