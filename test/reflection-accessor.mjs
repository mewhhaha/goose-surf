// Local #255 diagnostic. Only the disposable executor for queue entries 49/50
// changes. The normal hook builds the result, and the normal scraper reads it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRev, sha256File } from './manifest.mjs';
import { check, select } from './reflection-context.mjs';

const target = '/html/semantics/scripting-1/the-template-element/reflect-html-for.html';
const revisions = {
  '271fa4df69cbde54285910074c205d30755b3a25':'0a4c779bdc3b4fc2a9c8f28ddd0aa5bec0bec998dc4daa7eb54a3f5bb7a579e9',
  '4088846c90d285f08aa0cd842f66f700cbede383':'b933ce835904a7586a6b557be287f7838e13a4e35e556476b0ef8d42dd860f37',
};
const host = '60045f27ee214e6509921345db255109efd65cde2e88c15d6eefbea9a24804e9';
const digest = s => createHash('sha256').update(s).digest('hex');
const read = p => JSON.parse(readFileSync(p,'utf8'));

// This substitution runs after the normal getter calls harnessTouched().
// Only restore a saved callable data descriptor after successful registration.
export function instrument(source, restore) {
  assert.equal(digest(source),'1971eef69087b8bd0899d9d2f058acd927cf0ea4810f7b2d9c4309fba9c95b38');
  assert.equal(typeof restore,'boolean');
  return source
    .replace('let _setup;', `let _setup;
  let setup255 = false;
  const observe255 = initialPath === "${target}";
  const mark255 = label => { if (observe255) console.log("r255/" + label); };`)
    .replace('_setup && _setup({ output: false });', 'if (_setup) { _setup({ output: false }); setup255 = true; mark255("setup"); }')
    .replace('let impl = globalThis[name];', `let impl = globalThis[name];
      const original = observe255 && name === "test" && Object.getOwnPropertyDescriptor(globalThis, name);
      let observed = false;`)
    .replace('else if (impl) harnessTouched();', `else if (impl) harnessTouched();
            if (observe255 && name === "test" && !observed && _hookInstalled && setup255) {
              observed = true;
              mark255("first");
              if (original && original.value === impl && typeof impl === "function" && original.configurable) {
                if (${restore}) Object.defineProperty(globalThis, name, original);
                const d = Object.getOwnPropertyDescriptor(globalThis, name);
                if (d.configurable === original.configurable && d.enumerable === original.enumerable) {
                  if (d.value === impl && d.writable === original.writable) mark255("restored");
                  else if (typeof d.get === "function" && typeof d.set === "function") mark255("kept");
                }
              }
            }`)
    .replace('_hookInstalled = true;', '_hookInstalled = true; mark255("registered");')
    .replace('    } catch (e) {\n      globalThis.__ks_wpt_error', '      mark255("complete");\n    } catch (e) {\n      globalThis.__ks_wpt_error')
    .replace('const REF_MARKER =', 'const events255 = [];\nconst REF_MARKER =')
    .replace('const onConsole = msg => {', `const record255 = key => {
    if (testPath === "${target}" && page.url() === url && events255.length < 16) events255.push(key);
  };
  const dom255 = () => record255("dom"), load255 = () => record255("load");
  page.on("domcontentloaded", dom255);
  page.on("load", load255);
  const onConsole = msg => {
    if (msg.type() === "log" && /^r255\\/(setup|first|registered|kept|restored|complete)$/.test(msg.text()))
      record255(msg.text().slice(5));`)
    .replace('page.off("console", onConsole);', 'page.off("domcontentloaded", dom255); page.off("load", load255); page.off("console", onConsole);')
    .replace('results[idx] = {', 'results[idx] = { events255: [...events255], hook255: r.source === "hook",');
}

export function collect(row, restore) {
  assert.equal(row.test,target);
  const events = row.events255;
  const expected = ['registered','setup','first',restore ? 'restored' : 'kept','dom','load','complete'];
  const registered = events.includes('registered');
  const restored = events.includes('restored');
  const active = registered && restored === restore && expected.every(k=>events.includes(k)) &&
    events.length === expected.length &&
    ['registered','setup'].every(k=>events.indexOf(k)<events.indexOf('first')) &&
    events.indexOf('first') < events.indexOf(expected[3]) && events.indexOf('dom') < events.indexOf('load');
  const results = row.subtests.map(({name,status})=>[name,status]);
  const valid = active && row.hook255 === true && row.harness?.status === 'OK' &&
    row.actual === 'PASS' && results.length === 403 && results.every(([n,s])=>typeof n === 'string' && n && s === 'PASS');
  return {events,registered,restored,hook:row.hook255,valid,ordered:digest(JSON.stringify(results))};
}

function main() {
  const {GITHUB_WORKSPACE:base,RUNNER_TEMP:tmp,WPT_SRC:wpt,BEFORE,AFTER} = process.env;
  assert.deepEqual([BEFORE,AFTER],Object.keys(revisions));
  const {WORKERS,ONCE,TIMEOUT,VERIFY_MANIFEST,WPT_HOST_KIND} = process.env;
  assert.deepEqual([WORKERS,ONCE,TIMEOUT,VERIFY_MANIFEST,WPT_HOST_KIND],['1','1','31000','1','node']);
  assert(!process.env.KS_HOST && !process.env.WPT_PROFILE);
  const dir = mkdtempSync(join(tmp,'accessor-')), TESTS = join(dir,'pair.json');
  writeFileSync(TESTS,JSON.stringify(select(join(base,'out/pr-wpt/tests.json'),wpt)));
  assert.equal(sha256File(TESTS),'74d8e41bd63273f28a52fc7d3acf66b8dce80a0ab5f24d935d3cbb6f59fa19e2');
  let baseline;
  for (const [side,sha] of Object.entries({before:BEFORE,after:AFTER})) {
    const cwd = join(tmp,side), suite = join(cwd,'test/wpt-suite.mjs');
    assert.equal(gitRev(cwd),sha);
    assert.equal(sha256File(join(cwd,'out/ks-engine')),revisions[sha]);
    assert.equal(sha256File(join(cwd,'host/ks-serve.mjs')),host);
    assert.equal(sha256File(suite),'4d758a4ccfdc9989c99e6797887f19a1436e197686fa90d656fa74f1bce4902c');
    // One temporary sibling preserves import.meta.url-relative runner imports.
    const sibling = join(cwd,'test/.accessor-255.mjs');
    const adapter = readFileSync(suite,'utf8').replace("if (flag('--fresh-context'))",
      `import { instrument, collect } from "${import.meta.url}";
const restore = process.env.ARM === 'restore';
writeFileSync(runner,instrument(readFileSync(runner,'utf8'),restore));
if (flag('--fresh-context'))`).replace('const results = {}, groups = {};',
      `writeFileSync(process.env.TRACE, JSON.stringify(collect(rows[1],restore)));
const results = {}, groups = {};`);
    writeFileSync(sibling,adapter,{flag:'wx'});
    try {
      for (const ARM of ['control','restore']) {
        const path = join(dir,side+'-'+ARM), RESULTS=path+'.json', SUMMARY=path+'.summary', TRACE=path+'.trace';
        const child = spawnSync(process.execPath,[sibling,'--list'],{cwd,stdio:'ignore',
          env:{...process.env,TESTS,ARM,RESULTS,SUMMARY,TRACE}});
        try {
          const result = check(read(SUMMARY),read(RESULTS),sha,false,child.status);
          const trace = read(TRACE);
          if (side === 'before' && ARM === 'control' && result.ok && trace.valid) baseline = trace.ordered;
          const equivalent = result.ok && trace.valid && trace.ordered === baseline;
          console.log(side,ARM,JSON.stringify({result,trace,equivalent}));
          if (!equivalent) process.exitCode = 1;
        } catch {
          console.log(side,ARM,'invalid receipt',child.status);
          process.exitCode = 1;
        }
      }
    } finally { unlinkSync(sibling); }
  }
}
if (import.meta.main) main();
