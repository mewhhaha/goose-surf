// Every kind of white space and line end between the parts of a script, and
// what follows it: names, numbers, strings, regular expressions, points.
// KS_HOST names a native host; without it the Node host runs. --chromium
// checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium'), native = process.env.KS_HOST;
let host, browser;
if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
else {
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
  let text = '';
  const endpoint = await new Promise((done, failed) => {
    host.stdout.on('data', data => { const at = (text += data).match(/(ws|http):\/\/\S+/); if (at) done(at[0]); });
    host.once('exit', code => failed(new Error('The host ended: ' + code)));
  });
  browser = await chromium.connectOverCDP(endpoint);
}

const spaces = [9, 0xb, 0xc, 0x20, 0xa0, 0x1680, 0x2000, 0x2003, 0x200a, 0x202f, 0x205f, 0x3000, 0xfeff], ends = [0xa, 0xd, 0x2028, 0x2029];
// _ is where the white space goes.
const sources = {
  name: 'var x=1;_x', long: 'var aLongNameForIt=2;_aLongNameForIt', longest: 'var aNameOfMoreThanTwentyFourUnits=3;_aNameOfMoreThanTwentyFourUnits', first: '_typeof 1', keyword: 'var_y=4;y',
  number: '1;_25', afterNumber: '25_', betweenNumbers: '1_+_2.5_-_.5', afterName: 'var a={x:6};a_.x', afterPoint: 'var a={x:7};a._x', string: '_"s"', template: '_`t`', regex: '_/a/.test("a")', divide: '8_/_2',
  comment: '_/* c */_9', wide: 'var \u00e9=10;_\u00e9_', escaped: 'var b=11;_\\u0062', arrow: '(c_=>_c)(12)', twice: 'var x=13;__x', mixed: 'var x=14; _ x_;', bracket: '_[1,_2]_.length', private: '(new class{_#p=15;_get q(){return this._#p}}).q',
};
const inline = {returned: ['(function(){return_1})()', 1, undefined], arrowBreak: ['(d_=>d)(1)', 1, 'SyntaxError'], html: ['var x=1;_-->x', 'SyntaxError', undefined], line: ['var x=1;//_x', undefined, 1], lineBlock: ['var x=1, y=2;x/*_*/++y;x', 'SyntaxError', 1], open: ['var x=1;<!--_x', undefined, 1]};
let checks = 0;
try {
  const page = await browser.newPage();
  const run = source => page.evaluate(source => { try { const v = (0, eval)(source); return v === undefined ? 'undefined' : v; } catch (e) { return e.name; } }, source);
  for (const [name, source] of Object.entries(sources)) {
    const expected = await run(source.replaceAll('_', ' '));
    assert.notEqual(expected, 'SyntaxError', name);
    for (const space of [...spaces, ...ends]) {
      if (name === 'arrow' && ends.includes(space)) continue;
      assert.deepEqual(await run(source.replaceAll('_', String.fromCharCode(space))), expected, name + ' with U+' + space.toString(16));
      checks++;
    }
  }
  for (const [name, [source, space, end]] of Object.entries(inline)) for (const unit of [...spaces, ...ends]) {
    assert.equal(await run(source.replaceAll('_', String.fromCharCode(unit))), (ends.includes(unit) ? end : space) ?? 'undefined', name + ' with U+' + unit.toString(16));
    checks++;
  }
  await page.setContent('<p>no</p><script>var p = document.querySelector("p");\u00a0p.textContent = "yes";</script>');
  assert.equal(await page.textContent('p'), 'yes');
  console.log(checks + 1 + ' checks passed');
} finally { await browser.close().catch(() => {}); host?.kill(); }
