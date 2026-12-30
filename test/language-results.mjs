// Letters with several cases, numbers with many digits and yield before a template must give the results of Node.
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

// These run in Node and in the page. Each returns one line for each case.
function letters() {
  // Letters with a third form, those that only Unicode mode takes for equal, and some with one other form or none.
  const all = [...'σςΣβϐΒεϵΕθϑϴΘκϰΚπϖΠρϱΡφϕΦµμΜιͅΙ\u1fbeωΩΩkKKsSſåÅÅßẞiIıİṡẛṠǆǅǄǉǈǇǌǋǊǳǲǱвᲀВдᲁДоᲂОсᲃСтᲄᲅТъᲆЪѣᲇѢꙋᲈꙊⴀႠაᲐᏰᏸꭰᎠÿŸaAéÉаАñ中1_ΐΐΰΰ'];
  const text = all.join('') + '𐐀𐐨𐐁𐐩', lines = [];
  for (const [i, letter] of all.entries()) {
    const next = all[(i * 7 + 3) % all.length];
    const pairs = [letter, letter.toLowerCase(), letter.toUpperCase(), next].map(x => letter + x).join(next);
    for (const flags of ['gi', 'giu', 'giv']) {
      const found = [letter, `[${letter}]`, `[^${letter}]`, `[${letter}-${String.fromCharCode(letter.charCodeAt() + 5)}]`]
        .map(pattern => text.match(new RegExp(pattern, flags))?.join(''));
      const doubled = pairs.match(new RegExp(`(${letter})\\1`, flags));
      lines.push(JSON.stringify([letter, flags, found, doubled, pairs.search(new RegExp(`${letter}+${next}$`, flags.slice(1)))]));
    }
  }
  // One letter alone, or at the ends of the text, doesn't go through the matcher.
  const shapes = [c => c, c => 'x' + c, c => '^' + c, c => c + '$', c => `^${c}$`, c => `^${c}x`, c => `x${c}$`, c => `^${c}+`, c => `[${c}]{1,2}$`, c => `^[${c}x]+$`, c => `(?:${c})+`];
  const groups = ['kK\u212a', 'sS\u017f\u00df\u1e9e', 'iI\u0130\u0131', 'σςΣ', 'µμΜ', 'åÅ\u212b', 'ωΩ\u2126', 'éÉ', 'a1'];
  for (const group of groups) for (const letter of group) for (const flags of ['i', 'iu', 'iv', 'gi', 'giu', 'iy']) for (const shape of shapes) {
    const pattern = new RegExp(shape(letter), flags);
    const found = [...group].flatMap(other => [other, 'x' + other, `a${other}${other}x`]).map(text => {
      pattern.lastIndex = 0;
      return [pattern.test(text), text.replace(pattern, '-'), text.replace(pattern, x => x.length), text.search(pattern), text.split(pattern)].join();
    });
    lines.push(`${pattern} ${found.join(' ')}`);
  }
  for (const pattern of ['\\w', '\\W', '[^\\W]', '\\b']) for (const flags of ['gi', 'giu', 'giv']) lines.push(`${pattern} ${flags} ${text.match(new RegExp(pattern, flags)).join('')}`);
  for (const flags of ['i', 'iu', 'iv', 'u']) lines.push(`${flags} ${new RegExp('(𐐀b)\\1', flags).test('𐐀b𐐨B')} ${new RegExp('(?<=\\1(𐐀b))c', flags).test('𐐨B𐐀bc')}`);
  return lines;
}

function digits() {
  let seed = 5;
  const random = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, Math.floor(seed / 0x80000000 * n));
  const lines = [];
  for (let radix = 2; radix <= 36; radix++) {
    for (let k = 0; k < 24; k++) {
      const bits = Math.log2(radix), length = 1 + random(Math.ceil((k ? 120 : 1200) / bits));
      // Any digits, only the highest one, or a tail of zeros, which makes ties between two numbers.
      let text = Array.from({length}, (_, i) => (k % 3 === 1 ? radix - 1 : k % 3 === 2 && i > 52 / bits ? 0 : random(radix)).toString(36)).join('');
      if (k % 6 === 2) text += '1';
      if (k % 5 === 0) text = '-000000000000000' + text.toUpperCase() + ' 1';
      lines.push(`${radix} ${text} ${parseInt(text, radix)}`);
      const prefix = {2: '0b', 8: '0o', 16: '0x'}[radix], digits = /[^-].*?(?= |$)/.exec(text)[0];
      if (prefix) lines.push(`${prefix} ${Number(prefix + digits)} ${(0, eval)(prefix + digits)}`);
      if (radix === 8) lines.push(`0${digits} ${(0, eval)('0' + digits)}`);
    }
  }
  const half = '1' + '0'.repeat(52);
  for (const tail of ['0', '1', '10', '01', '11', '1' + '0'.repeat(70), '1' + '0'.repeat(70) + '1', '0' + '1'.repeat(70)]) {
    for (const last of ['', '1']) lines.push(`${tail} ${parseInt(half.slice(0, -1) + (last || '0') + tail, 2)}`);
  }
  for (const text of ['', '-', '0x', '-0', '-0x1F', '+12px', '9007199254740993', '123456789012345678901234567890', '9'.repeat(308), '9'.repeat(309), '0'.repeat(400) + '7', '\u00a07']) {
    for (const radix of [undefined, 0, 1, 10, 16, 36, 37, -1, 4294967312]) {
      const value = parseInt(text, radix);
      lines.push(`${text} ${radix} ${Object.is(value, -0) ? '-0' : value}`);
    }
  }
  return lines;
}

function yields() {
  const bodies = [
    'yield`a`', 'yield `a${1}b`', 'yield/**/`a`', 'yield\n`a`', 'yield/*\n*/`a`', '`${yield}`', '`${yield`a`}b${yield `c`}`', '`x${yield}`+(yield`y`)',
    'yield`a``b`', 'yield`abc`.length', 'yield`a`+`b`', 'yield`a`,yield`b`', '[yield`a`,yield]', 'x=yield`a`', 'return yield`a`',
    'yield* `ab`', 'yield yield`a`', 'x=1?yield`a`:yield`b`', 'x={a:yield`a`}', 'for(x of yield`ab`)yield`${x}`', 'yield`\\u{61}`', 'if(yield`a`)yield`b`;else yield`c`',
  ];
  const lines = [];
  for (const body of bodies) for (const strict of ['', '"use strict";']) {
    let result = '';
    try {
      const calls = (0, eval)(`(function*(){${strict}let x;${body}\n})`)();
      for (let sent = 0, step; sent < 9 && !(step = calls.next(sent)).done; sent++) result += JSON.stringify(step.value) + ' ';
    } catch (error) { result += error.name; }
    lines.push(`${strict} ${body} -> ${result}`);
  }
  return lines;
}

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  for (const cases of [letters, digits, yields]) {
    const got = await page.evaluate(cases), want = cases();
    const wrong = want.flatMap((expected, i) => got[i] === expected ? [] : [`${expected}\n  not ${got[i]}`]);
    assert.equal(wrong.length, 0, `${cases.name}: ${wrong.length} of ${want.length} differ\n${wrong.slice(0, 5).join('\n')}`);
  }
  console.log('ok language results');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
