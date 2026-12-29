// What is drawn as selected and what toString says leaves out text that
// user-select keeps from being selected. Whether an element is editable matters
// for that only at the outermost editable one, so that deep trees must not cost
// a walk to the top for each element of the way. KS_HOST names a native host;
// without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// Which text is selected, for random trees of elements in one line.
const atRandom = seed => {
  const any = n => (seed = seed * 16807 % 2147483647) % n, one = l => l[any(l.length)], wrong = [];
  for (let round = 0; round < 60; round++) {
    const p = document.createElement('p'), all = [p];
    for (let i = 0; i < 25; i++) {
      const b = document.createElement('b');
      if (!any(3)) b.style.userSelect = one(['none', 'none', 'text', 'all', 'auto']);
      else if (!any(3)) b.setAttribute('contenteditable', one(['', 'true', 'false', 'plaintext-only', 'TRUE', 'inherit']));
      b.append('w' + i + ',');
      all.push(one(all).appendChild(b));
    }
    document.body.replaceChildren(p);
    const own = e => (e.getAttribute('contenteditable') ?? 'inherit').toLowerCase();
    const host = e => { // e is where editing begins
      if (!['', 'true', 'plaintext-only'].includes(own(e))) return false;
      for (let up = e.parentElement; up && own(up) !== 'false'; up = up.parentElement) if (own(up) !== 'inherit') return false;
      return true;
    };
    const selectable = e => {
      for (; e; e = e.parentElement) {
        if (host(e)) return true;
        const v = getComputedStyle(e).userSelect;
        if (v !== 'auto') return v !== 'none';
      }
      return true;
    };
    let want = '';
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) if (selectable(walk.currentNode.parentElement)) want += walk.currentNode.data;
    getSelection().selectAllChildren(document.body);
    const got = getSelection().toString().trim();
    if (got !== want) wrong.push(`${p.innerHTML}: ${got}, not ${want}`);
  }
  return wrong.slice(0, 2);
};
const loop = () => {
  const best = {};
  for (const depth of [5, 50]) {
    document.body.innerHTML = '<div>'.repeat(depth) + '<p>text</p>'.repeat(300);
    getSelection().selectAllChildren(document.body);
    for (let i = 0; i < 9; i++) {
      const from = performance.now();
      getSelection().toString();
      best[depth] = Math.min(best[depth] ?? Infinity, performance.now() - from);
    }
  }
  return best;
};

try {
  let output = '';
  const url = await new Promise((done, fail) => {
    host.stdout.setEncoding('utf8').on('data', s => { output += s; const m = /ws:\/\/\S+(?=\s)/.exec(output); if (m) done(m[0]); });
    host.once('exit', code => fail(new Error('the host left with ' + code)));
  });
  const browser = await chromium.connectOverCDP(url), page = await browser.newPage();
  await page.setContent('<!doctype html><body></body>');
  for (const seed of [3, 11]) assert.deepEqual(await page.evaluate(atRandom, seed), []);
  const best = await page.evaluate(loop), times = `${best[5].toFixed(1)} ms at a depth of 5, ${best[50].toFixed(1)} at one of 50`;
  console.log(times);
  assert.ok(best[50] < 9 * best[5], times);
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
}
