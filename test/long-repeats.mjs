// A repeated group must match a long text as in Node, in as many rounds as the text has.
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

// Runs in Node and in the page.
function matches() {
  const n = 2 ** 18;
  const cases = [
    [/^(a|b)*c/, 'ab', 'c'], [/^(?:ab)*c/, 'ab', 'c'], [/^(?:(a)|b)*c/, 'ab', 'c'], [/^(?:a|ab)*!/, 'ab', '!'],
    [/^(?:a|b|cd)*?!/, 'ab', '!'], [/^(?:(a)|bc|(d))*x/, 'abc', 'x'], [/^(?:(\w+)(\s*),?)*!/, 'ab ,', '!'],
    [/^(?:(?!x)[^])*x/, 'ab', 'xy'], [/^(?:(?=(\w))\1,?)+$/, 'a,b', ''], [/c(?<=^(?:(a)|b)*c)/, 'ab', 'c'],
    [/^(?:"((?:[^"\\]|\\.)*)"(,|$))+/, '"a\\"b",', '"c"'], [/^(?:[^"\\]|\\.)*"/, 'a\\"', '"'],
    [/^(?:(.)\1|(?<last>.))+$/u, '😀😀a', 'b'], [/^(?:(a)|b){3,}$/i, 'aB', ''], [/^(?:[ab]c?){1000000,}?!/, 'abc', '!'],
    [/^(?:(a)|b)*c/, 'ab', 'd'], [/(?:[a-z]+|\d+|\s)+/y, 'ab1 ', '!'],
  ];
  const short = value => value && [value.length, value.slice(0, 9), value.slice(-9)];
  return cases.map(([re, unit, tail]) => {
    const text = unit.repeat(n) + tail, m = re.exec(text);
    return JSON.stringify([String(re), m && [...m].map(short), m?.index, re.test(text), text.search(re),
      short(text.replace(re, '<$1>')), text.split(re).length]);
  });
}

// Too many rounds to keep, or to try, must end the match and leave the page as it was.
function limits() {
  const long = 'ab'.repeat(2500000) + 'c';
  const thrown = [() => /^((a)|(b))*!/.test(long), () => long.replace(/^((a)|(b))*!/g, ''), () => long.split(/((a)|(b))*!/)]
    .map(call => { try { return call(); } catch (error) { return error.name; } });
  return [thrown, /^(a|b)*c/.test(long)];
}
function runaway() {
  const text = 'a'.repeat(60);
  const forward = /^(?:(a+)+)+$/.test(text + 'b');
  const behind = /(?<=b(a+)+)$/.test(text);
  // A lookbehind stopped by the step limit must leave the next match reading forward.
  return [forward, behind, /[a]/.test('a'), /a+/.test('a'), /^(a+)+$/.exec('aaa')[1]];
}

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(matches), matches());
  assert.deepEqual(await page.evaluate(limits), [['RangeError', 'RangeError', 'RangeError'], true]);
  const answer = await Promise.race([page.evaluate(runaway), delay(20000, 'the page never answered', {ref: false})]);
  assert.deepEqual(answer, [false, false, true, true, 'aaa']);
  console.log('ok long repeats');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
