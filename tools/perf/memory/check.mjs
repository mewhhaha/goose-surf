#!/usr/bin/env node
// Does mem.mjs still find the planted leaks of cases.html, by path and line, and nothing on a clean page?
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)), out = mkdtempSync(join(tmpdir(), 'mem-check-'));
const lines = readFileSync(join(here, 'cases.html'), 'utf8').split('\n');
const at = text => 'cases.html:' + (lines.findIndex(l => l.includes(text)) + 1);
// case: [what holds it, the code of the line that makes it, which list, repeats in a batch]
const PLANTED = {
  leakObjects: ['kept[*]', 'leakObjects:'], leakNodes: ['kept[*]', 'leakNodes:'], leakText: ['kept[*]', 'leakText:'],
  leakClosure: ['m (internal field).get(*)[*]', 'leakClosure:'], leakCache: ['cache.users.get(*)', 'class User'],
  leakNumbers: ['app.times', 'leakNumbers:', 'grown'], leakList: ['app.newest', 'leakList:'], leakTimer: ['a waiting timer', 'leakTimer:'],
  leakPromise: ['app.times[*]', 'async function waiting'], leakHost: ['the host.get(*).get(*)', '', 'hostGroups', 100],
  innerHTML: ['NOTHING owns it and the collector does not watch it: never freed', '  innerHTML:'],
  attribute: ['NOTHING owns it and the collector does not watch it: never freed', 'const text ='],
  keptFrame: ['windows[*]', '', 'groups', 10], worker: ['a[*]', '', 'workerGroups', 50],
};
const CLEAN = ['churnObjects', 'map', 'json', 'promise', 'listener', 'timer', 'observer', 'frame'];
const run = (name, iters) => new Promise(ok => {
  const file = join(out, name + '.json');
  execFile(process.execPath, [join(here, 'mem.mjs'), 'case:' + name, '--why', '--iters', iters, '--json', file], { maxBuffer: 1e8 }, (e, text, err) => {
    try { ok(JSON.parse(readFileSync(file)).goose); } catch { ok({ failed: err || String(e) }); }
  });
});
let bad = 0;
const say = (good, text) => { console.log((good ? 'ok   ' : 'FAIL ') + text); if (!good) bad++; };
const jobs = [
  ...Object.entries(PLANTED).map(([name, [path, code, list = 'groups', iters = 200]]) => async () => {
    const m = await run(name, iters), found = (m.why?.[list] ?? []).filter(g => g.path === path);
    const where = g => g.sites ? Object.keys(g.sites).join() : JSON.stringify(m.why.page.sites[g.site - 1]).replace(/\["\w*",(\d+),".*?([\w.]+)\?.*/, '$2:$1');
    const good = found.some(g => new RegExp((code ? at(code) : '') + '(?!\\d)').test(where(g)));
    say(good, `${name}: ${path}${code ? ', ' + at(code) : ''}` + (good ? '' : `\n     got ${m.failed ?? JSON.stringify((m.why?.[list] ?? []).map(g => [g.path, where(g)]))}`));
  }),
  ...CLEAN.map(name => async () => {
    const m = await run(name, 200), found = m.why && [...m.why.groups, ...m.why.grown, ...m.why.hostGroups];
    say(found?.length === 0, `${name}: nothing is held` + (found?.length ? ' but got ' + JSON.stringify(found.map(g => g.path)) : m.failed ?? ''));
  }),
];
await Promise.all([0, 1].map(async () => { while (jobs.length) await jobs.shift()(); }));
rmSync(out, { recursive: true, force: true });
console.log(bad ? `${bad} failed` : 'all as planted');
process.exit(bad ? 1 : 0);
