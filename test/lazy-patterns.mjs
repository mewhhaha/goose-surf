// A lazy part of a pattern must match as in Node, and must not read the text past a short match.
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
  const cases = [
    [/a{2,4}?/g, 'aaaaaaa'], [/a{2,4}?b/g, 'ab aab aaaaab'], [/a{0}?b/g, 'aab'], [/^a{3}?$/, 'aaaa'], [/x??/g, 'xx'],
    [/<(.+?)>(.*?)<\/\1>/g, '<a>1</b></a><b></b>'], [/(?:(a)|b)*?c/g, 'abc bac c'], [/(a.*?)(b.*?)?c/g, 'a1b2c3 ac'],
    [/(?:(\w)-??)+?;/g, 'a-b;c;'], [/a.*?$/gm, 'a1\na2\r\na3'], [/a.*?b/g, 'a\nb a1b'], [/a.*?b/gs, 'a\nb a1b'],
    [/A[^x]*?B/gi, 'aXb a1b'], [/a.*?b/y, 'a1b a2b', 4], [/a.*?b/y, ' a1b'], [/a(?=.*?c).*?b/g, 'a1b ac2b'],
    [/^.??$/u, '😀'], [/^.??$/, '😀'], [/.{2}?/gu, '😀a😁'], [/😀.*?\ude00/gu, '😀😁\ude00'], [/[^]*?😁/gu, '😀a😁b😁'],
    [/(?<=(.{1,2}?))c/, 'abc'], [/(?<=a(.*?)(.*?))c/g, 'abbc aac'], [/(?<=😀.*?)b/gu, '😀aba😀b'], [/(?<!a.??)b/g, 'ab a1b a12b'],
    [/(?<name>.*?)=(?<value>.*?)(?:;|$)/dg, 'a=1;b=;=3'], [/[\p{L}--b]+?b/gv, 'aéb b'],
  ];
  return cases.map(([re, text, start = 0]) => {
    re.lastIndex = start;
    const m = re.exec(text), after = re.lastIndex;
    return JSON.stringify([String(re), m, m?.index, m?.groups, m?.indices, after, text.match(re),
      text.replace(re, '[$&|$1]'), text.split(re), text.search(re)]);
  });
}

// Reading to the end from every match takes minutes here; the short matches take milliseconds.
function growth() {
  const n = 40000;
  return [
    '/* a */ b\n'.repeat(n).replace(/\/\*[\s\S]*?\*\//g, '').length,
    '/* a */ b\n'.repeat(n).replace(/\/\*[\s\S]*?\*\//gu, '').length,
    ',a,b'.repeat(n).replace(/(?<=,[^]*?,)b/g, '').length,
  ];
}

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(matches), matches());
  const grown = await Promise.race([page.evaluate(growth), delay(15000, 'the page never answered', {ref: false})]);
  assert.deepEqual(grown, growth());
  console.log('ok lazy patterns');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
