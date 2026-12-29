// The short ways of the interpreter: methods of strings, functions of Math and
// switches with many cases give what Node gives, whatever a page changes, and
// what a switch costs does not depend on its number of cases. Breakpoints and
// steps stop where they should. KS_HOST names a native host; without it the
// Node host runs.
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

// These run in Node as well, and leave everything as it was.
const strings = () => {
  const results = {}, text = 'a\u00e9\ud83d\ude00z', prototype = String.prototype;
  const at = [0, 1, 3, 4, 5, -1, 1.9, -0.5, -0, NaN, Infinity, 1e20, '2', undefined, null];
  const show = x => Object.is(x, -0) ? '-0' : String(x);
  const all = () => {
    const seen = [];
    for (const i of at) {
      for (const read of [() => text.charCodeAt(i), () => (text + '').charCodeAt(i), () => 'x'.extra(i), () => text.indexOf('z')]) {
        try { seen.push(show(read())); } catch (e) { seen.push(e.name); }
      }
    }
    return seen.join();
  };
  const run = (name, change, key) => {
    const was = Object.getOwnPropertyDescriptor(prototype, key);
    all(); change(); results[name] = all();
    if (was) Object.defineProperty(prototype, key, was); else delete prototype[key];
    results[name + ', undone'] = all();
  };
  const own = (target, key, descriptor) => Object.defineProperty(target, key, {configurable: true, ...descriptor});
  run('nothing', () => {}, 'none');
  run('another function', () => { prototype.charCodeAt = i => i + 1; }, 'charCodeAt');
  run('a getter', () => own(prototype, 'charCodeAt', {get() { return i => typeof i; }}), 'charCodeAt');
  run('a number', () => { prototype.charCodeAt = 1; }, 'charCodeAt');
  run('nothing left', () => { delete prototype.charCodeAt; }, 'charCodeAt');
  run('one of all objects', () => { delete prototype.charCodeAt; own(Object.prototype, 'charCodeAt', {value: () => 'object'}); }, 'charCodeAt');
  delete Object.prototype.charCodeAt;
  run('a new one', () => own(prototype, 'extra', {value(i) { return this.length + i; }}), 'extra');
  run('a function of Math', () => { prototype.indexOf = Math.floor; }, 'indexOf');
  const numbers = [0, -0, 1, -1, 0.5, -0.5, 2, NaN, Infinity, -Infinity, 4294967295, 2 ** 53, '3', undefined];
  for (const name of ['abs', 'floor', 'ceil', 'trunc', 'sqrt', 'min', 'max', 'imul'])
    results[name] = numbers.map(a => show(Math[name](a)) + ':' + numbers.map(b => show(Math[name](a, b))) + show(Math[name](1, a, 2))).join() + show(Math[name]());
  return results;
};
const switches = () => {
  const results = {}, marks = [];
  const make = (count, name, end = '') => Function('x', `let r = ''; switch (x) {${Array.from({length: count}, (_, i) => `case ${name(i)}: r += ${i}; ${i % 5 === 3 ? '' : 'break;'}`).join('\n')}${end}} return r;`);
  const values = count => [...Array(count + 2).keys()].flatMap(i => [i, -i, i / 2, 'k' + i, `${i}`, 'k'.repeat(i & 7) + i]);
  for (const count of [1, 3, 4, 5, 8, 11, 40, 300]) {
    results['numbers ' + count] = values(count).map(make(count, i => i - 2)).join();
    results['strings ' + count] = values(count).map(make(count, i => `'k${i}'`)).join();
    results['mixed ' + count] = values(count).map(make(count, i => i % 3 ? i / 2 : `'${i}'`, 'default: r += "none"')).join();
  }
  const odd = x => {
    switch (x) {
      case 0: return 'zero';
      case 'a': case 'b': marks.push('ab');
      default: marks.push('default');
      case 1: return marks.length;
      case 'a': return 'twice';
      case -1: return 'minus';
      case '': return 'empty';
      case 1e21: return 'large';
      case '__proto__': return 'proto';
    }
  };
  results.odd = [0, -0, 'a', 'b', 'ab'[1], 1, -1, '', 1e21, '__proto__', NaN, null, undefined, true, 1n, Symbol(), {}, [], new String('a'), 'x'.repeat(99)].map(odd).join();
  const some = [1, 'a', 2];
  const notAll = x => { switch (x) { case 1: return 'one'; case some.shift(): return 'taken'; case 2: return 'two'; case 3: return 'three'; case 'z': return 'z'; } };
  results.notAll = [2, 'a', 'z', 3].map(notAll).join() + some.length;
  // Long loops are compiled.
  const loop = n => {
    let r = 0;
    for (let i = 0; i < n; i++) switch (i % 9) { case 0: r += 1; case 1: r ^= 2; break; case 2: continue; case 4: r *= 3; r &= 65535; break; case 7: r--; break; default: r += 5; }
    return r;
  };
  results.loop = loop(20000);
  return results;
};

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const context = await browser.newContext();
  const open = async () => { const page = await context.newPage(); await page.setContent('<!doctype html><body>'); return page; };
  const page = await open();
  for (const check of [strings, switches]) {
    const wanted = check(), found = await page.evaluate(check);
    for (const name of Object.keys(wanted)) assert.equal(found[name], wanted[name], name);
  }

  // A frame's strings have the frame's methods.
  assert.deepEqual(await page.evaluate(() => {
    const frame = document.body.appendChild(document.createElement('iframe')).contentWindow;
    const source = 'function scan(text) { let sum = 0; for (let i = 0; i < 1500; i++) sum += text.mine(i); return sum; }';
    frame.eval(source + 'String.prototype.mine = () => 2;');
    window.eval(source + 'String.prototype.mine = () => 1;');
    const result = [scan('a'), frame.scan('a'), scan('a')];
    frame.String.prototype.mine = () => 3;
    return [...result, scan('a'), frame.scan('a')];
  }), [1500, 3000, 1500, 1500, 4500]);

  // Bytecode moves when scripts that are gone are collected.
  const client = await context.newCDPSession(page);
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 30; i++) await client.send('Runtime.evaluate', {expression: `${i === 20 ? 'globalThis.kept' + round + ' =' : ''} (x => { switch (x) { ${Array.from({length: 40}, (_, k) => `case 'r${round}n${k}': return ${k};`).join('')} } })`});
    await client.send('HeapProfiler.collectGarbage');
  }
  assert.deepEqual(await page.evaluate(() => [kept0('r0n39'), kept1('r1n' + 7), kept2('r2n20'), kept2('r1n20') ?? null]), [39, 7, 20, null]);

  // One place where two breakpoints of a recursion, a loop and steps meet.
  await client.send('Debugger.enable');
  await client.send('Runtime.evaluate', {expression: `function down(n) {
  if (n === 0) return 0;
  return down(n - 1) + 1;
}
function kind(x) {
  switch (x) {
    case 1: return 'one';
    case 2: return 'two';
    case 3: return 'three';
    case 4: return 'four';
  }
  return 'none';
}
function loop() {
  let sum = 0;
  for (let i = 0; i < 2000; i++)
    sum += i;
  return sum;
}
//# sourceURL=stops.js`});
  const stops = async (expression, lines, moves) => {
    const ids = [], seen = [];
    for (const [lineNumber, condition] of lines) ids.push((await client.send('Debugger.setBreakpointByUrl', {url: 'stops.js', lineNumber, condition})).breakpointId);
    const stopped = async ({callFrames: [{functionName, location, callFrameId}]}) => {
      const {result} = await client.send('Debugger.evaluateOnCallFrame', {callFrameId, expression: 'typeof n === "number" ? n : typeof i === "number" ? i : -1', returnByValue: true});
      seen.push(`${functionName}:${location.lineNumber}:${result.value}`);
      await client.send('Debugger.' + (moves.shift() ?? 'resume'));
    };
    client.on('Debugger.paused', stopped);
    const {result} = await client.send('Runtime.evaluate', {expression});
    client.off('Debugger.paused', stopped);
    for (const breakpointId of ids) await client.send('Debugger.removeBreakpoint', {breakpointId});
    return [result.value, ...seen];
  };
  assert.deepEqual(await stops('down(2)', [[2]], []), [2, 'down:2:2', 'down:2:1']);
  assert.deepEqual(await stops('loop()', [[16, 'i === 1500 || i === 1501']], []), [1999000, 'loop:16:1500', 'loop:16:1501']);
  assert.deepEqual(await stops('kind(3)', [[8]], []), ['three', 'kind:8:-1']);
  assert.deepEqual(await stops('kind(1) + kind(4)', [[9]], []), ['onefour', 'kind:9:-1']);
  // Not once more when the breakpoint is gone, and again when it is back.
  assert.deepEqual(await stops('down(2)', [], []), [2]);
  assert.deepEqual(await stops('down(2)', [[2]], ['stepInto', 'stepOut']), [2, 'down:2:2', 'down:2:2', 'down:2:1']);
  await client.send('Debugger.disable');

  const best = await (await open()).evaluate(() => {
    const make = count => Function('x', `switch (x) {${Array.from({length: count}, (_, i) => `case 'case${i}': return ${i};`).join('')}} return -1;`);
    const time = count => {
      const pick = make(count), names = Array.from({length: count}, (_, i) => 'case' + i);
      const run = () => { let sum = 0; for (let i = 0; i < 20000; i++) sum += pick(names[i % count]); return sum; };
      let least = Infinity;
      for (let i = 0; i < 8; i++) { const t = performance.now(); run(); least = Math.min(least, performance.now() - t); }
      return least;
    };
    return {few: time(8), many: time(512)};
  });
  console.log(`20,000 switches take ${best.few.toFixed(1)} ms with 8 cases and ${best.many.toFixed(1)} ms with 512`);
  assert.ok(best.many < best.few * 5 + 1, 'what a switch costs grows with its cases');
  await browser.close();
  console.log('Interpreter loop passed');
} finally {
  host.kill('SIGTERM');
  await exited;
}
