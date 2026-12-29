// The engine skips to the places where a pattern can begin, and looks ASCII
// characters of a class up in a table. Every match must be the one Node finds.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});

// These run in Node and in the page.
function classes() {
  const lines = [], parts = ['a-k', 'K', 's', 'm-z', 'A-Z', '\\u212a', '\\u017f', '\\d', '\\W', '\\s', '@-\\[', '`-\\{', '\\x70-\\xff', '\\0-\\x1f', '\\u2100-\\u2200', '\\u1f600'];
  for (const a of parts) for (const b of ['', ...parts]) for (const not of ['', '^']) for (const flags of ['', 'i', 'u', 'iu', 'iv']) {
    const re = new RegExp(`^[${not}${a}${b}]$`, flags);
    let seen = '';
    for (let c = 0; c < 128; c++) seen += re.test(String.fromCharCode(c)) ? 1 : 0;
    lines.push(`${re} ${seen}`);
  }
  for (const source of ['[\\w-]', '[a-]', '[a', '[b-a]', '[(]', '[&&a]', '[\\q]', '[a--]', '[\\p{No}', '[^\\d-x]']) for (const flags of ['', 'i', 'u', 'iv', 'v']) {
    let made = true;
    try { new RegExp(source, flags); } catch (e) { made = e.name; }
    lines.push(`${source} ${flags} ${made}`);
  }
  return lines;
}
function matches() {
  let seed = 99;
  const random = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; };
  const pick = list => list[random(list.length)];
  const char = () => pick(['a', 'b', 'B', 'k', 's', '1', ' ', '\\n', 'é', '😀', '\\ud83d', '\\w', '\\W', '\\d', '.', '[^]', '[a-k]', '[^b]', '[é1]']);
  const part = depth => {
    const kind = random(depth ? 12 : 7);
    const inside = () => Array.from({length: 1 + random(2)}, () => Array.from({length: random(3)}, () => part(depth - 1)).join('')).join('|');
    if (kind === 0) return pick(['^', '$', '\\b', '\\B']);
    if (kind < 7) return char() + pick(['', '', '', '*', '+', '?', '*?', '{2}', '{0}']);
    if (kind < 9) return `(${pick(['?=', '?!', '?<=', '?<!'])}${inside()})`;
    return `(${pick(['', '?:', '^|', '$|', '|'])}${inside()})${pick(['', '', '*', '?', '{1,2}'])}`;
  };
  const starts = ['(^|[^.])', '(?!\\s)', '(?<!\\w)', '(?<=a)', '(?=[ab])', '(?:^|\\s)', '$|', '(?:$)?', '(?:(?!a)\\w)*', '()'];
  const out = [];
  for (let i = 0; i < 4000; i++) {
    const flags = 'g' + pick(['', 'i']) + pick(['', 'm']) + pick(['', 's']) + pick(['', '', 'u', 'v']) + pick(['', '', '', 'y']);
    const re = new RegExp((random(2) ? pick(starts) : '') + part(2) + part(1), flags);
    // Node finds empty matches between the halves of a pair even in Unicode mode.
    const pairs = re.unicode || re.unicodeSets ? [] : ['😀', '\ud83d', '\ude00'];
    const text = Array.from({length: random(16)}, () => pick(['a', 'b', 'B', 'k', 'S', '1', ' ', '\n', 'é', 'É', '.', ...pairs])).join('');
    re.lastIndex = random(3) ? 0 : random(text.length + 2);
    const found = [];
    for (let n = 0; n < 4; n++) { const m = re.exec(text); found.push(m && [m.index, ...m], re.lastIndex); }
    re.lastIndex = 0;
    out.push(JSON.stringify([String(re), text, found, text.search(re), text.replace(re, '<$&>')]));
  }
  // More arms than the engine once looked at, and backreferences and names at the start.
  const words = Array.from({length: 90}, (_, i) => 'xyz'[i % 3] + i.toString(36)).join('|');
  for (const re of [RegExp(`\\b(?:${words})\\b`, 'g'), /(?:(a)|b)\1c/g, /(?:\1|(a))b/g, /(?<n>^|,)\k<n>b/g, /(?=(b))\1/g,
    /(?!a)[^]b/gu, /(?<=a|^)😀b/gu, /(?:^|a)\ud83d./gu, /(?=.b)[😀-😂]/gv, /(?!a)\ude00/gu, /(?!a)\ude00/g])
    out.push(JSON.stringify('x0,,b zq y1 aab x2s 😀b aac a😀b \ud83db \ude00 bc zz b'.replace(re, '<$&>')));
  return out;
}
// A look at the whole text from every place in it ran out of steps long before the match.
function far() { return /(?=[^]*?!)a/.exec('x'.repeat(40000) + 'a!')?.index; }

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  for (const check of [classes, matches]) {
    const got = await page.evaluate(check), want = check();
    assert.equal(got.length, want.length);
    const at = want.findIndex((line, i) => line !== got[i]);
    if (at >= 0) assert.equal(got[at], want[at]);
  }
  assert.equal(await page.evaluate(far), 40000);
  console.log('ok pattern starts');
} finally {
  host.kill();
}
process.exit();
