// Loops over the characters of a text, as scanners, hashes and escaping functions write them: chains of
// comparisons with && and ||, == next to ===, tests of a range, charAt and charCodeAt, and a text that grows by
// a little each turn. Each function runs before it is compiled and after, and the results are compared with
// Node's, in the page's own world and in an isolated one, also after a method of String.prototype changes and
// with collections in the middle of a loop. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const results = String.raw`(() => {
const lines = [];
const show = v => typeof v === 'number' ? (Object.is(v, -0) ? '-0' : String(v)) : typeof v === 'string' ? v.length > 200 ? v.length + 'x' + sum(v) : JSON.stringify(v) : typeof v === 'bigint' ? v + 'n' : Array.isArray(v) ? '[' + v.map(show) + ']' : String(v);
const sum = s => { let h = 7; for (let i = 0; i < s.length; i++) h = h * 31 + s.charCodeAt(i) | 0; return h; };
const attempt = (f, ...a) => { try { return show(f(...a)); } catch (e) { return 'threw ' + (e && e.name || show(e)); } };
// Each function runs before it is compiled and after, for every set of arguments.
const both = (name, f, sets) => {
  const before = sets.map(a => attempt(f, ...a()));
  for (let i = 0; i < 60; i++) attempt(f, ...sets[i % sets.length]());
  sets.forEach((a, i) => {
    const after = attempt(f, ...a());
    lines.push(name + ' ' + i + ' ' + before[i]);
    if (after !== before[i]) lines.push(name + ' ' + i + ' compiled ' + after);
  });
};

// What a comparison may meet. Reading an object's value is noted, so that it happens as often and in order.
let calls = '';
const told = (name, v) => ({valueOf() { calls += name; return v; }});
const odd = [() => 0, () => -0, () => 1, () => 48, () => 57, () => 47.5, () => 57.5, () => 127, () => NaN, () => Infinity, () => -Infinity, () => -1, () => '0', () => '48', () => '', () => ' 1 ', () => 'a',
  () => null, () => undefined, () => true, () => false, () => 1n, () => 48n, () => told('o', 48), () => told('p', NaN), () => told('q', '57'), () => [], () => [48], () => ({}), () => Symbol.iterator,
  () => ({valueOf() { throw new RangeError; }})];
const loop = body => new Function('x', 'y', 'let r = 0; for (let i = 0; i < 3; i++) { ' + body + ' } return r;');
const noted = f => (...a) => { calls = ''; let r; try { r = f(...a); } catch (e) { r = 'threw ' + e.name; } return r + calls; };
const tests = {
  eq0: 'if (x == 0) r += 1; else r += 10;', eq1: 'if (x == 1 || x == 48) r += 1;', eqs: 'if (x == 1 && y == 48) r += 1; else r += 10;', ne: 'if (x != 48) r += 1;', neor: 'if (x != 48 || y != 1) r += 1;',
  seqor: 'if (x === 48 || x === 57 || x === "0") r += 1;', sneor: 'if (x !== 48 || y !== 48) r += 1;', range: 'if (x >= 48 && x <= 57) r += 1;', ranges: 'if (x >= 1 && x <= 31 || x == 127 || x >= 48 && x <= 57) r += 1; else r += 10;',
  outside: 'if (x < 48 || x > 57) r += 1;', ornan: 'if (x < y || x > y) r += 1; else r += 10;', orle: 'if (x <= y || x == 1) r += 1;', eqvar: 'if (x == y || x != y) r += 1;', seqvar: 'if (x === y || y === 1) r += 1;',
  not: 'if (!(x >= 48 && x <= 57)) r += 1;', ternary: 'r += x >= 48 && x <= 57 ? 1 : x == 0 ? 2 : 3;', value: 'r += (x == 48 || x >= 57) + "";', whiles: 'let k = x; while (k >= 50 && k <= 60) { k++; r++; if (r > 20) break; }',
  dowhile: 'let k = 0; do k++; while (k < 5); r += k;', dowhileor: 'let k = x; do { r++; if (r > 30) break; } while (k-- >= 50 || k == 3);', reversed: 'if (0 == x || 48 <= x && 57 >= x) r += 1;', mixed: 'if (x >= 48 && y <= 57) r += 1; if (x >= 48 && x <= 57 && y >= 48 && y <= 57) r += 10;',
  steps: 'let k = x; ++k; r += k; k++; r += k; --k; r -= k; const was = k--; r += was - k;'};
for (const [name, body] of Object.entries(tests)) both(name, noted(loop(body)), odd.flatMap(x => [() => [x(), x()], () => [x(), 48], () => [48, x()]]));
// The same in a function that is small enough to become part of its caller.
const digit = c => { if (c >= 48 && c <= 57) return 1; return 0; }, letter = c => { if (c == 95 || c >= 65 && c <= 90 || c >= 97 && c <= 122) return 1; return 0; };
both('inlined', s => { let n = 0; for (let k = 0; k < 400; k++) for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); n += digit(c) + 2 * letter(c); } return n; }, [() => ['a1_Z$9'], () => ['é½٣'], () => ['']]);

// Places in a text, and characters of one and of two units.
const texts = ['', 'a', 'abcdefghijklmnopqrst', 'caf\u00e9 \u00ff\u0100', 'a\ud83d\ude00b', '\ud83d', '\u0000x\u007f\u0080', 'x'.repeat(300)];
const places = [0, 1, 3, 19, 20, -1, -0.5, -0, 0.9, 1.5, -0.999, NaN, Infinity, -Infinity, 1e10, 4294967296, '1', ' 2', 'x', null, undefined, true, 1n, {}, [1], {valueOf: () => 2}, {valueOf() { throw new RangeError; }}, Symbol.iterator];
both('charCodeAt', (s, n) => { let r = []; for (let i = 0; i < 2; i++) r.push(s.charCodeAt(n)); return r; }, texts.flatMap(s => places.map(n => () => [s, n])));
both('charAt', (s, n) => { let r = []; for (let i = 0; i < 2; i++) r.push(s.charAt(n)); return r; }, texts.flatMap(s => places.map(n => () => [s, n])));
both('no place', s => { let r = []; for (let i = 0; i < 2; i++) r.push(s.charAt(), s.charCodeAt(), s.charAt(i, 5)); return r; }, texts.map(s => () => [s]));
both('other receivers', s => { let r = ''; for (let i = 0; i < 3; i++) r += s.charCodeAt(i) + s.charAt(i); return r; }, [() => [new String('abc')], () => [{charCodeAt: i => i * 2, charAt: i => 'own' + i}], () => [{}], () => [null], () => ['abc']]);

// Texts that grow.
const escape = value => {
  const string = String(value), length = string.length, first = string.charCodeAt(0);
  let index = -1, unit, result = '';
  while (++index < length) {
    unit = string.charCodeAt(index);
    if (unit == 0) { result += '\uFFFD'; continue; }
    if (unit >= 1 && unit <= 31 || unit == 127 || index == 0 && unit >= 48 && unit <= 57 || index == 1 && unit >= 48 && unit <= 57 && first == 45) { result += '\\' + unit.toString(16) + ' '; continue; }
    if (index == 0 && length == 1 && unit == 45) { result += '\\' + string.charAt(index); continue; }
    if (unit >= 128 || unit == 45 || unit == 95 || unit >= 48 && unit <= 57 || unit >= 65 && unit <= 90 || unit >= 97 && unit <= 122) { result += string.charAt(index); continue; }
    result += '\\' + string.charAt(index);
  }
  return result;
};
const names = ['', '-', '-1a', '1a', 'plain', 'md:hover:bg-[var(--x)]', 'a\u0000b', 'tab\there', 'caf\u00e9', '\ud83d\ude00', '\ud83d', '-'.repeat(40), 'w-1/2 '.repeat(50), 0, null];
both('escape', escape, names.map(n => () => [n]));
both('copy', s => { let r = ''; for (let i = 0; i < s.length; i++) r += s.charAt(i); return r + (r === s); }, texts.map(s => () => [s]));
both('by index', s => { let r = ''; for (let i = 0; i < s.length; i++) r += s[i]; return r + (r === s); }, texts.map(s => () => [s]));
both('in front', s => { let r = ''; for (let i = 0; i < s.length; i++) r = s.charAt(i) + r; return r; }, texts.map(s => () => [s]));
both('wider', s => { let r = ''; for (let i = 0; i < s.length; i++) { r += s.charAt(i); if (i === 2) r += '\u4e00\ud83d'; if (i === 5) r += '\ude00'; } return [r, r.length, r.codePointAt(3)]; }, texts.map(s => () => [s]));
// Two that share a beginning do not grow into each other.
both('branches', s => { const all = []; for (let i = 0; i < 6; i++) { const a = s + 'a', b = s + 'b', c = a + 'c', d = a + 'd'; all.push(a, b, c, d, a + b, c + d); } return all.join(); }, [() => [''], () => ['xy'], () => ['z'.repeat(63)], () => ['z'.repeat(64)], () => ['z'.repeat(130)]]);
both('with others', v => { let r = ''; for (let i = 0; i < 3; i++) { r += v; r += i; r += 'x'; } return r; }, [1, -0, 1.5, NaN, null, undefined, true, 10n, 'y', [1, 2], {}, Symbol.iterator].map(v => () => [v]));
both('without a call', n => { let r = ''; for (let i = 0; i < n; i++) r += 'ab'; return [r.length, r]; }, [() => [0], () => [5], () => [33], () => [3000]]);

// Collections while a text grows: what was joined before must not come back as something else.
const grow = (rounds, seed, waste) => {
  let all = 0, keep = [];
  for (let k = 0; k < rounds; k++) {
    let r = '', junk;
    for (let i = 0; i < 40; i++) {
      const c = (k * 7 + i * seed) % 62;
      r += c >= 0 && c <= 9 ? c : c <= 35 || c == 36 ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZa'.charAt(c - 10) : String.fromCharCode(61 + c);
      if (i % 8 === 0) { keep.push({r, k}); if (waste) junk = new Array(waste).fill(r + k); }
    }
    if (keep.length > 300) { for (const o of keep) all = all * 31 + sum(o.r) * (o.k + 1) | 0; keep = []; }
    all = all * 31 + r.length + r.charCodeAt(k % 40) + (junk ? junk.length : 0) | 0;
  }
  return all;
};
both('grown', grow, [() => [3, 3, 0], () => [5, 5, 10], () => [70, 11, 0]]);
// Each round leaves some 200 kB behind.
lines.push('collected ' + grow(1500, 11, 5000));

// The methods, and then a getter in their place, change once all is compiled.
const P = String.prototype, {charAt, charCodeAt} = P, define = Object.defineProperty;
const both2 = s => { let r = ''; for (let i = 0; i < 4; i++) r += s.charAt(i) + s.charCodeAt(i); return r; };
for (let i = 0; i < 50; i++) both2('wxyz');
const changed = (name, put, back) => { put(); lines.push(name + ' ' + attempt(both2, 'wxyz') + ' ' + attempt(both2, 'wxyz')); back(); lines.push(name + ' back ' + attempt(both2, 'wxyz') + ' ' + attempt(escape, 'a:b')); };
const method = (k, value) => define(P, k, {value, writable: true, configurable: true, enumerable: false});
changed('charAt', () => method('charAt', function (i) { return '<' + this[i] + '>'; }), () => method('charAt', charAt));
changed('charCodeAt', () => method('charCodeAt', i => i + 100), () => method('charCodeAt', charCodeAt));
changed('swapped', () => { method('charCodeAt', charAt); method('charAt', charCodeAt); }, () => { method('charCodeAt', charCodeAt); method('charAt', charAt); });
changed('getter', () => define(P, 'charAt', {get() { return () => typeof this; }, configurable: true}), () => method('charAt', charAt));
changed('gone', () => { delete P.charAt; }, () => method('charAt', charAt));
changed('from Object', () => { delete P.charAt; Object.prototype.charAt = () => '!'; }, () => { delete Object.prototype.charAt; method('charAt', charAt); });
return lines.join('\n');
})()`;

// Random functions of the same kind: conditions with && and || over what comparisons meet, and the jumps around them.
const random = seed => {
  const below = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x6d2b79f5 | 0; return ((seed ^ seed >>> 13) >>> 0) % n; };
  const one = (...all) => all[below(all.length)];
  const atom = () => {
    const x = one('a', 'b', 'i', 'c');
    if (below(4) === 0) return one(`${x} >= 48 && ${x} <= 57`, `${x} >= 1 && ${x} <= 3`, x, `!${x}`, `${x} == null`, `${x} === 'x'`);
    const y = one('0', '1', '2', '3', '48', '57', '-1', '2.5', '97', 'NaN', 'a', 'b', 'i', 'c'), op = one('<', '<=', '>', '>=', '==', '!=', '===', '!==');
    return below(6) ? `${x} ${op} ${y}` : `${y} ${op} ${x}`;
  };
  const condition = depth => {
    if (!depth || below(3) === 0) return atom();
    const both = `(${condition(depth - 1)}) ${one('&&', '||')} (${condition(depth - 1)})`;
    return one(both, both, both.replace(/^\(([^()]*)\)/, '$1'), `!(${both})`);
  };
  const statement = depth => {
    const test = condition(below(4)), kind = depth ? below(10) : 0;
    if (kind < 3) return one(`if (${test}) r += 2; else r -= 1;`, `r += (${test}) ? 3 : 5;`, 't += s.charAt(i);', `r += s.charCodeAt(i + ${one('0', '1', '-1', '0.5', '-0.5')}) | 0;`, `if (${test}) continue;`,
      `x = ${test};`, `t += ${one('i', 'c', 'a', 's[i]', 't.length')};`, `if (${test}) t += 'y';`, '++c;', 'c--;', 'r += c++;', 'r += ++c;');
    if (kind < 5) return `if (${test}) { ${statement(depth - 1)} ${statement(depth - 1)} } else { ${statement(depth - 1)} }`;
    return one(`{ let k = 0; do k++; while (k < 3 && (${test})); r += k; }`, `{ let k = 0; while (${test} || k < 2) { if (++k > 4) break; r += k; } }`, `for (let j = 0; j < 3 && (${test}); j++) r += j;`, `if (${test}) break;`);
  };
  return `(a, b, s) => { let r = 0, t = '', x = 0, c = 0; for (let i = 0; i < 7; i++) { c = s.charCodeAt(i); ${Array.from({length: 1 + below(4)}, () => statement(2)).join(' ')} } return [r, t, x, c].map(String).join(); }`;
};
const functions = Array.from({length: 600}, (_, i) => random(i * 7919 + 1));
const randomResults = `(() => {
const values = [0, 1, 2, 48, 57, 97.5, NaN, '1', 'x', '', null, undefined, true, -0, 1e9], texts = ['abc', '0123456789', '', 'x\\u00e9\\ud83d\\ude00z'];
return [${functions.join(',\n')}].map(f => {
  const go = () => Array.from({length: 10}, (_, k) => { try { return f(values[(k * 7 + 3) % 15], values[(k * 4 + 1) % 15], texts[k % 4]); } catch (e) { return e.name; } }).join('|');
  const before = go();
  for (let k = 0; k < 7; k++) go();
  const after = go();
  return JSON.stringify(before === after ? before : before + ' compiled ' + after);
}).join('\\n');
})()`;

const wanted = new Map([results, randomResults].map(source => [source, runInNewContext(source).split('\n')]));
assert.ok(![...wanted.values()].flat().some(line => / compiled /.test(line)), 'the reference agrees with itself');
try {
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><p>text');
  const cdp = await page.context().newCDPSession(page);
  const {frameTree} = await cdp.send('Page.getFrameTree');
  const {executionContextId} = await cdp.send('Page.createIsolatedWorld', {frameId: frameTree.frame.id, worldName: 'loops'});
  for (const [world, contextId] of [['page', undefined], ['isolated', executionContextId]]) {
    for (const [expression, lines] of wanted) {
      const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression, contextId, returnByValue: true});
      assert.ok(!exceptionDetails, `${world}: ${exceptionDetails?.exception?.description}`);
      const got = result.value.split('\n'), at = got.findIndex((line, i) => line !== lines[i]);
      assert.ok(at < 0 && got.length === lines.length, `${world}, line ${at}:\n  Surf ${got[at]}\n  Node ${lines[at]}\n  ${expression === results ? '' : functions[at]}`);
    }
  }
  console.log(`Loops over text: ok, ${[...wanted.values()].flat().length} results (${native ? 'native' : 'node'})`);
  await browser.close();
} finally {
  host.kill();
  await exited;
}
