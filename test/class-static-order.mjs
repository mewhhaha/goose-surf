// Static fields and static blocks see every method of their class, also those
// written further down, while computed names keep the order of the source.
// KS_HOST names a native host; without it the Node host runs.
// --chromium checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
let host, browser;

const checks = {
  'methods below are there'() {
    class A {
      static x = [typeof this.f, typeof this.prototype.g, typeof this.later, this.v];
      static { this.y = this.f(); }
      static f() { return 'f' + typeof this.later; }
      static get v() { return 'v'; }
      g() {}
      static later = 1;
    }
    return [A.x, A.y];
  },
  'private members below are there'() {
    class A {
      static x = [this.#f(), this.#v, #late in this];
      static #n = 1;
      static { this.#v = 2; this.y = this.#v; }
      static #f() { return 'f'; }
      static get #v() { return #n in this ? this.#n : 'early'; }
      static set #v(n) { this.#n = n; }
      static #late;
    }
    return [A.x, A.y];
  },
  'names in order, then values in order'() {
    const log = [], say = x => (log.push(x), x), name = x => ({toString() { return say(x); }});
    class A {
      static [name('a')] = say('=a');
      [name('b')]() {}
      static { say('block'); }
      static [name('c')] = say('=c');
      [name('d')] = say('=d');
      static [name('e')];
      static [name('f')]() {}
      static g = say('=g');
    }
    return [log, Object.keys(A)];
  },
  'names of functions, name and length'() {
    const s = Symbol('s');
    class A {
      static ['a' + 1] = () => {};
      static [s] = function () {};
      static #p = class {};
      static 7 = () => {};
      static p = this.#p.name;
      static seen = [this.name, this.length];
      static name() { return 'own'; }
      static length = 'long';
    }
    return [A.a1.name, A[s].name, A.p, A[7].name, A.seen.map(x => typeof x), A.name(), A.length];
  },
  'this, super and the class name'() {
    class Base { static hi() { return this.word; } }
    const A = class Inner extends Base {
      static word = 'word';
      static x = [super.hi(), this === Inner, (() => super.hi())()];
      static { this.y = super.hi() + new.target; }
      static hi() { return 'not this one'; }
    };
    return [A.x, A.y];
  },
  'an error on the way'() {
    const log = [];
    let kept;
    try {
      class A {
        static a = (kept = this, log.push('a'));
        static { throw Error('stop'); }
        static [(log.push('name'), 'b')] = log.push('b');
        static f() {}
      }
    } catch (e) { log.push(e.message); }
    try { class B { static a = log.push('never'); static [(() => { throw Error('name'); })()] = 1; } } catch (e) { log.push(e.message); }
    try { class C { static a = log.push('never'); static [C] = 1; } } catch (e) { log.push(e.name); }
    return [log, Object.getOwnPropertyNames(kept)];
  },
  'classes inside of fields and names'() {
    const log = [], say = x => (log.push(x), x);
    class A {
      static [say('a')] = class { static [say('x')] = say(this.f()); static [say('y')] = say('=y'); static f() { return 'inner'; } };
      static [class { static [say('k')] = say('b'); static get v() { return this.k; } }.v] = say(this.f());
      static f() { return 'outer'; }
    }
    return [log, Object.keys(A)];
  },
  'yield in a name, made again and again'() {
    const garbage = () => { for (let i = 0; i < 300; i++) if ([{i}, 'g' + i].length !== 2) throw Error(); };
    function* make(i) { return class { static [yield 'one'] = (garbage(), this.f(i)); static [yield 'two'] = eval('this.f(-i)'); static f(x) { return {x}; } }; }
    const all = [];
    for (let i = 0; i < 400; i++) { const g = make(i); g.next(); g.next('p' + i); garbage(); all.push(g.next('q' + i).value); }
    return all.every((A, i) => A['p' + i].x === i && A['q' + i].x === -i && Object.keys(A).length === 2);
  },
};
const expected = [
  [['function', 'function', 'undefined', 'v'], 'fundefined'],
  [['f', 'early', false], 2],
  [['a', 'b', 'c', 'd', 'e', 'f', '=a', 'block', '=c', '=g'], ['a', 'c', 'e', 'g']],
  ['a1', '[s]', '#p', '7', ['function', 'number'], 'own', 'long'],
  [['word', true, 'word'], 'wordundefined'],
  [['name', 'a', 'stop', 'name', 'ReferenceError'], ['length', 'name', 'prototype', 'f', 'a']],
  [['a', 'k', 'b', 'x', 'y', 'inner', '=y', 'outer'], ['a', 'b']],
  true,
];

try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  for (const [i, [name, check]] of Object.entries(checks).entries())
    assert.deepEqual(await page.evaluate(`({${check.toString().replace(/^'[^']*'/, 'f')}}).f()`), expected[i], name);
  console.log('ok class static order');
} finally {
  if (reference) await browser?.close();
  host?.kill();
}
process.exit();
