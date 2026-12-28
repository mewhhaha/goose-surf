// Elements made after others were collected take their places for attributes.
// Compiled code and the engine must agree on which places are free: otherwise
// an element's attributes link to themselves and looking one up never ends.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(join(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  const check = page.evaluate(async () => {
    // Made beforehand, so that the loop itself makes no strings.
    const ids = Array.from({length: 200}, (_, i) => 'v' + i);
    const fill = () => ids.map(id => {
      const e = document.createElement('p');
      e.className = 'item';
      e.id = id;
      document.body.appendChild(e);
      return e;
    });
    for (let round = 0; round < 300; round++) {
      document.body.textContent = '';
      const wrong = fill().findIndex((e, i) => e.className !== 'item' || e.id !== ids[i] || e.attributes.length !== 2);
      if (wrong >= 0) return `round ${round}, element ${wrong}`;
      await new Promise(done => setTimeout(done)); // lets the old elements be collected
    }
    return 'ok';
  });
  const result = await Promise.race([check, delay(15000, 'the page never answered', {ref: false})]);
  assert.equal(result, 'ok');
  console.log('ok attribute places');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
