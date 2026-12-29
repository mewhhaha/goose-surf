// Compiled functions that call each other, in a page: the same results as in
// Node, see fixtures/js/compiled-calls.js. KS_HOST names a native host; without
// it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const source = ['prelude', 'compiled-calls'].map(name => readFileSync(`fixtures/js/${name}.js`, 'utf8')).join('\n');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const expected = [];
  runInNewContext(source, {console: {log: line => expected.push(line)}});
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const got = await page.evaluate(code => {
    const lines = [];
    Function('console', code)({log: line => lines.push(line)});
    return lines;
  }, source);
  assert(expected.length > 0);
  assert.deepEqual(got, expected);
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
