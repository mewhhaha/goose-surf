// Manual #255 diagnostic only. Run two consecutive queue entries through
// each immutable tree's own unmodified WPT entry point and reference checks.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtures } from './reflection-milestones.mjs';
import { gitRev, sha256File } from './manifest.mjs';

const previous = '/html/dom/elements/global-attributes/dir-auto-dynamic-simple-replace.html';
const target = '/html/semantics/scripting-1/the-template-element/reflect-html-for.html';
const expected = [previous, target];
const selection = '764c58b827a0c2c67c5f1fb8da080be79907994e4788f5c1a0bc66e85a40bcde';
const read = p => JSON.parse(readFileSync(p, 'utf8'));

export function select(file, root) {
  assert.equal(sha256File(file), selection);
  const list = read(file);
  assert.equal(new Set(list).size, 824);
  const ordered = list.map((t,i) => [(i*7919)%10007,t]).sort((a,b) => a[0]-b[0])
    .map(p => p[1]).filter(t => !t.includes('.https.'));
  // With two entries, wpt-suite's spread keeps this exact input order.
  assert.deepEqual(ordered.slice(49,51), expected);
  assert(fixtures(root).has(target)); // Original pinned document and all five harness scripts.
  assert.equal(sha256File(join(root,previous)), '7b792d072b6c0f7ede7c497ea5b98a865832b17877c8d2f5acf9383f472a4a15');
  assert.equal(sha256File(join(root,previous.replace('-replace.', '-ref.'))),
    '5015273e7ac38e4ee89e709d4b4779ac1044db1c2ab4b225ce2ae0a06fd546aa');
  return expected;
}

export function check(summary, rows, sha, fresh, code) {
  assert.equal(summary.build.gitCommit, sha);
  assert.equal(summary.build.hostMode, 'node');
  assert(summary.manifest.ok && summary.coverage.ok && summary.once === true);
  assert.equal(summary.freshContext, fresh);
  assert.equal(summary.total, 2);
  assert.equal(summary.workers, 1);
  assert.equal(summary.timeoutMs, 31000);
  assert.equal(summary.wptHost, 'web-platform.test');
  assert.deepEqual(Object.keys(rows), expected);
  const outcomes = expected.map(id => {
    const r = rows[id];
    assert(['PASS','FAIL','TIMEOUT','ERROR','CRASH'].includes(r.actual));
    assert(Number.isSafeInteger(r.pass) && r.pass >= 0 && Array.isArray(r.failed));
    return [r.actual,r.pass,r.failed.length];
  });
  const ok = code === 0 && summary.retries === 0 && summary.lostContext === 0 &&
    outcomes.every(([status,count,failed], i) => status === 'PASS' && count === (i ? 403 : 0) && failed === 0);
  return {build:summary.build,fresh,code,outcomes,retries:summary.retries,lost:summary.lostContext,ok};
}

function main() {
  const {GITHUB_WORKSPACE:base, RUNNER_TEMP:tmp, WPT_SRC:wpt} = process.env;
  const list = select(join(base,'out/pr-wpt/tests.json'),wpt);
  const dir = mkdtempSync(join(tmp,'context-'));
  const TESTS = join(dir,'pair.json');
  writeFileSync(TESTS,JSON.stringify(list));
  console.log('selection',selection,'indexes 49 50',...list,'pair',sha256File(TESTS));
  for (const side of ['before','after']) {
    const cwd = join(tmp,side);
    const sha = process.env[side.toUpperCase()];
    assert.equal(gitRev(cwd),sha);
    assert.equal(sha256File(join(cwd,'test/wpt-suite.mjs')),
      '4d758a4ccfdc9989c99e6797887f19a1436e197686fa90d656fa74f1bce4902c');
    for (const fresh of [false,true]) {
      const path = join(dir,side+(fresh ? '-fresh' : '-reused'));
      const RESULTS = path+'.json', SUMMARY = path+'-summary.json';
      const args = ['test/wpt-suite.mjs','--list'];
      if (fresh) args.push('--fresh-context');
      const started = performance.now();
      const child = spawnSync(process.execPath,args,{cwd,env:{...process.env,TESTS,RESULTS,SUMMARY},stdio:'ignore'});
      try {
        const result = check(read(SUMMARY),read(RESULTS),sha,fresh,child.status);
        console.log(side,JSON.stringify({...result,pairMs:Math.round(performance.now()-started)}));
        if (!result.ok) process.exitCode = 1;
      } catch {
        console.log(side,JSON.stringify({fresh,code:child.status,invalidReceipt:true}));
        process.exitCode = 1;
      }
    }
  }
}
if (import.meta.main) main();
