// Long data URLs read as the URL parser writes them.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const open = async () => {
    await page.goto('about:blank');
    await page.setContent('<!doctype html><body>');
  };

  await open();
  const long = 'A'.repeat(600);
  // What is written, and what it reads as.
  const addresses = [
    ['data:image/png;base64,' + long, 'data:image/png;base64,' + long],
    [' \ndata:,' + long + '\t ', 'data:,' + long],
    ['data:,a\r\nb\tc' + long, 'data:,abc' + long],
    ['DATA:,' + long, 'data:,' + long],
    ['data:,"<a b>`{|}^\\%zz%41' + long, 'data:,"<a b>`{|}^\\%zz%41' + long],
    ['data:,\u00e9\x7f' + long, 'data:,%C3%A9%7F' + long],
    ['data:,' + long + '?"\'<a b>', 'data:,' + long + '?%22\'%3Ca%20b%3E'],
    ['data:,' + long + '#"<a b>`{', 'data:,' + long + '#%22%3Ca%20b%3E%60{'],
    ['data:,' + long + '#', 'data:,' + long + '#'],
    ['data:/x/../{' + long, 'data:/%7B' + long],
    ['data://h/../{' + long, 'data://h/%7B' + long],
    [long, 'http://b.example/d/' + long],
  ];
  const read = await page.evaluate(list => {
    document.head.innerHTML = '<base href="http://b.example/d/e">';
    return list.map(([raw]) => {
      const i = document.createElement('img');
      i.setAttribute('src', raw);
      return [raw, i.src];
    });
  }, addresses);
  const short = list => list.map(pair => pair.map(s => s.replace(long, 'A..A')));
  assert.deepEqual(short(read), short(addresses));
  // About 30 ms. It took seconds when each read went through every character in JavaScript.
  const reading = await page.evaluate(() => {
    const i = document.createElement('img');
    i.setAttribute('src', 'data:image/png;base64,' + 'A'.repeat(700000));
    const start = performance.now();
    for (let k = 0; k < 20; k++) i.src;
    return performance.now() - start;
  });
  assert(reading < 1000, `20 reads of a long address took ${reading} ms`);
  console.log('ok long data URLs read as parsed');

} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
