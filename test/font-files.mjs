// Which files of a font split by unicode-range a page loads: the one that shows
// a character, and the next only when that one turns out to lack it.
// KS_HOST names a native host; without it the Node host runs. CHROMIUM: compare with it as well.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || join(root, 'examples'), 'package.json'))('playwright-core');
const font = name => readFileSync(join(root, `fonts/Liberation${name}-Regular.ttf`));
// Mono has no double vertical line, U+2016. Sans and Serif have.
const fonts = { sans: font('Sans'), serif: font('Serif'), mono: font('Mono') };
const rare = '\u2016';
const face = (family, file, range) => `@font-face{font-family:${family};src:url(/${file})${range ? `;unicode-range:${range}` : ''}}`;
const page = (css, family, text, body = '') => `<!doctype html><meta charset=utf-8><link rel=icon href=data:,><style>${css}p{font:50px ${family},serif}</style><p><span>${text}</span></p>${body}`;
const all = 'U+0-2fff';
// name: page, files in the order they are asked for, a font as wide as the text
const pages = {
  lastRule: [page(face('A', 'sans', all) + face('A', 'mono', all), 'A', 'Q'), ['mono'], 'mono'],
  lacking: [page(face('A', 'serif', all) + face('A', 'sans', all) + face('A', 'mono', all), 'A', rare), ['mono', 'sans'], 'sans'],
  twoFamilies: [page(face('A', 'sans') + face('B', 'mono'), 'A,B', 'Q'), ['sans'], 'sans'],
  secondFamily: [page(face('A', 'mono') + face('B', 'sans'), 'A,B', rare), ['mono', 'sans'], 'sans'],
  missing: [page(face('A', 'sans', all) + face('A', 'none', all), 'A', 'Q'), ['none', 'sans'], 'sans'],
  twoMissing: [page(face('A', 'sans', all) + face('A', 'none2', all) + face('A', 'none', all), 'A', 'Q'), ['none', 'none2', 'sans'], 'sans'],
  otherRange: [page(face('A', 'mono', 'U+30-7f') + face('A', 'sans', 'U+2016'), 'A', rare), ['sans'], 'sans'],
  added: [page(face('A', 'mono', 'U+0-7f') + face('A', 'sans', 'U+2010-201f'), 'A', 'Q'), ['mono'], 'mono',
    `document.querySelector('span').textContent='${rare}'`, ['mono', 'sans'], 'sans'],
  // An optional font goes unused when it comes late: the next is wanted as well.
  optional: [page(face('A', 'mono').replace('}', ';font-display:optional}') + face('B', 'sans') + face('C', 'serif'), 'A,B,C', 'Q'), ['mono', 'sans'], 'mono'],
  swap: [page(face('A', 'mono').replace('}', ';font-display:swap}') + face('B', 'sans'), 'A,B', 'Q'), ['mono'], 'mono'],
  // The letter in the box is as wide as a zero.
  units: [page(face('A', 'sans', all) + face('A', 'mono', all), 'A', 'Q', '<div style="font:50px A;width:2ch"></div>'), ['mono'], 'mono'],
};
let asked = [];
const server = createServer((request, reply) => {
  const name = request.url.slice(1);
  if (pages[name]) return void reply.writeHead(200, { 'content-type': 'text/html' }).end(pages[name][0]);
  if (name === 'canvas') return void reply.writeHead(200, { 'content-type': 'text/html' }).end(page(face('A', 'sans', all) + face('A', 'mono', all), 'serif', ''));
  if (name === 'last') return void reply.writeHead(200, { 'content-type': 'text/html' }).end(page(face('A', 'mono', 'U+11,U+1000-1001') + face('A', 'sans', 'U+1F000-10FFFD'), 'A', '\u{1f0a1}'));
  asked.push(name);
  if (!fonts[name]) return void reply.writeHead(404).end();
  reply.writeHead(200, { 'content-type': 'font/ttf', 'cache-control': 'max-age=600' }).end(fonts[name]);
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/`;

async function check(browser, other = false) {
  const results = {};
  const widthOf = 'document.querySelector("span").getBoundingClientRect().width';
  // Two frames after the fonts are there no more of them can come to be wanted.
  const settled = p => p.evaluate(`(async()=>{for(let i=0;i<6;i++){document.body.offsetWidth;await document.fonts.ready;await new Promise(f=>requestAnimationFrame(()=>setTimeout(f)))}})()`);
  for (const [name, [, files, like, change, more, then]] of Object.entries(pages)) {
    const context = await browser.newContext(), p = await context.newPage();
    // As wide as the same text in the font alone, which has a document of its own.
    const alone = async file => p.evaluate(async file => {
      const f = new FontFace('Alone', `url(/${file})`); document.fonts.add(await f.load());
      const s = document.querySelector('span').cloneNode(true); s.style.fontFamily = 'Alone'; s.style.position = 'absolute';
      document.querySelector('p').append(s);
      const w = s.getBoundingClientRect().width; s.remove(); document.fonts.delete(f); return w;
    }, file);
    asked = [];
    await p.goto(base + name); await settled(p);
    assert.deepEqual(asked, files, `${name}: files`);
    // Chromium leaves an optional font that comes late unused.
    assert.equal(await p.evaluate(widthOf), await alone(name === 'optional' && other ? 'sans' : like), `${name}: width`);
    if (change) {
      asked = [...files];
      await p.evaluate(change); await settled(p);
      assert.deepEqual(asked.filter((f, i) => asked.indexOf(f) === i), more, `${name}: files after the change`);
      assert.equal(await p.evaluate(widthOf), await alone(then), `${name}: width after the change`);
    }
    results[name] = asked;
    await context.close();
  }
  return results;
}
// Text on a canvas takes files from the cache at once, one after another too.
async function canvas(browser) {
  const p = await (await browser.newContext()).newPage();
  await p.goto(base + 'canvas');
  const [got, right] = await p.evaluate(async rare => {
    for (const f of ['sans', 'mono']) await (await fetch('/' + f)).arrayBuffer();
    const c = document.createElement('canvas').getContext('2d'), width = font => { c.font = font; return c.measureText(rare).width; };
    const got = width('50px A');
    document.fonts.add(await new FontFace('Alone', 'url(/sans)').load());
    return [got, width('50px Alone')];
  }, rare);
  assert.equal(got, right, 'canvas');
}
// How unicode-range is told back, what it refuses and which characters it has,
// beside the words of the standard: random ones that are mostly nearly right.
async function ranges(browser) {
  const p = await (await browser.newContext()).newPage();
  await p.goto(base + 'canvas');
  const wrong = await p.evaluate(async () => {
    const told = v => {
      const out = [], pairs = [];
      for (const r of v.split(',')) {
        const m = /^\s*u\+(?:([0-9a-f]{1,6})(?:-([0-9a-f]{1,6}))?|([0-9a-f]{0,5}\?{1,6}))\s*$/i.exec(r);
        if (!m || m[3]?.length > 6) return null;
        const a = parseInt(m[3] ? m[3].replace(/\?/g, '0') : m[1], 16), b = parseInt(m[3] ? m[3].replace(/\?/g, 'f') : m[2] ?? m[1], 16);
        if (a > b || b > 0x10ffff) return null;
        out.push('U+' + a.toString(16).toUpperCase() + (a === b ? '' : '-' + b.toString(16).toUpperCase())); pairs.push([a, b]);
      }
      return [out.join(', '), pairs];
    };
    let seed = 7;
    const below = n => (seed = seed * 48271 % 2147483647) % n, pick = l => l[below(l.length)];
    const hex = () => pick(['0', '7f', '10FFFF', '110000', '4e00', '9FFF', 'ffffff', '00041', '0000041', '', 'g', '100000', '10fffe', '1F6']);
    const space = () => (below(4) ? '' : pick([' ', '\t', '\n ', '\u00a0', '\u3000', '\v', '/**/']));
    const one = () => space() + pick(['U+', 'u+', 'U+', 'u+', 'U +', 'U', '+', '']) + hex() + pick(['', '', '-' + hex(), '?', '??', '??????', '-', '?-7f', ' -7f', '?1']) + space();
    const wrong = [];
    for (let i = 0; i < 6000; i++) {
      let v = one();
      for (let k = below(3); k; k--) v += pick([',', ',', ', ', ';', ',,']) + one();
      if (below(3)) v = v.replace(/[;g]|\/\*\*\/| (?=\+|-)/g, '').replace(/(^|,)\s*(?=\+?[0-9a-f])/gi, '$1U+').replace(/U\+\+/g, 'U+');
      const right = told(v);
      let got = null, face;
      try { const f = new FontFace('R', 'url(/none)'); f.unicodeRange = v; got = f.unicodeRange; face = f; } catch (e) { if (e.name !== 'SyntaxError') got = String(e); }
      if (got !== (right && right[0])) { wrong.push([v, got, right && right[0]]); continue; }
      if (!face || i % 4) continue;
      document.fonts.add(face);
      for (const c of [0x41, 0x7f, 0x80, 0x4e00, 0x1f600, 0x10fffd, 0x10ffff, right[1][0][0], right[1].at(-1)[1]]) {
        if (c >= 0xd800 && c < 0xe000) continue;
        // Without a file, a face that has the character isn't ready yet.
        const has = !document.fonts.check('10px R', String.fromCodePoint(c));
        if (has !== right[1].some(([a, b]) => c >= a && c <= b)) wrong.push([v, c, has]);
      }
      document.fonts.delete(face);
    }
    return wrong;
  });
  assert.deepEqual(wrong.slice(0, 10), []);
}
// The engine's own numbers go through the same: a range that ends in the last plane.
async function lastPlane(browser) {
  const p = await (await browser.newContext()).newPage();
  asked = [];
  await p.goto(base + 'last');
  await p.evaluate('document.body.offsetWidth;document.fonts.ready.then(()=>0)');
  assert.deepEqual(asked, ['sans'], 'a range that ends at U+10FFFD');
}

const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  await check(browser);
  await canvas(browser);
  await ranges(browser);
  await lastPlane(browser);
  if (process.env.CHROMIUM) {
    const other = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ['--no-sandbox'] });
    await check(other, true);
    await other.close();
  }
  console.log('ok font files', native ? 'native' : 'node');
} finally { host.kill(); server.close(); }
process.exit();
