#!/usr/bin/env node
// Static class fields that call a static method written later in the same class. Every line should say "ok".
//   node tools/perf/findings/longrun/static.mjs [--chromium] [--engine out/ks-serve]
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path'; import { fileURLToPath } from 'node:url'; import { parseArgs } from 'node:util';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { values: opt } = parseArgs({ options: { chromium: { type: 'boolean' }, engine: { type: 'string', default: join(root, 'out/ks-serve') } } });
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const cases = {
  'method before the field': 'class M { static f() { return 1 } static x = M.f() } return M.x',
  'method after the field': 'class M { static x = M.f(); static f() { return 1 } } return M.x',
  'the same through this': 'class M { static x = this.f(); static f() { return 1 } } return M.x',
  'instance method after the field': 'class M { static x = new M().f(); f() { return 1 } } return M.x',
  'method after a static block': 'let x; class M { static { x = M.f() } static f() { return 1 } } return x',
  'private method after the field': 'class M { static x = M.#f(); static #f() { return 1 } } return M.x',
  'computed keys in source order': 'let s = ""; class M { static [(s += "a", "x")] = (s += "c"); [(s += "b", "y")]() {} } return s === "abc" ? 1 : s',
};
const profile = opt.chromium && mkdtempSync(join(tmpdir(), 'static-'));
const child = opt.chromium ? spawn('/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] }) : spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'inherit'] });
const ws = await new Promise(ok => { let s = ''; (opt.chromium ? child.stderr : child.stdout).on('data', d => { s += d; const m = /(ws:\/\/\S+)/.exec(s); if (m) ok(m[1]); }); });
const page = await (await chromium.connectOverCDP(ws)).contexts()[0].newPage();
for (const [name, body] of Object.entries(cases)) console.log(name.padEnd(34), await page.evaluate(`(() => { ${body} })()`).then(v => v === 1 ? 'ok' : 'WRONG: ' + v, e => 'WRONG: ' + e.message.split('\n')[0]));
child.kill('SIGKILL'); if (profile) { await new Promise(r => setTimeout(r, 300)); rmSync(profile, { recursive: true, force: true }); }
process.exit();
