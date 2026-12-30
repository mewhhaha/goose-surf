// When something changes in or beside a see-through group, only the bands of rows
// it is in are painted again. The picture has to be the one that a page shows
// whose pictures are always painted as a whole.
// KS_HOST names a native host; without it the Node host runs. SEEDS=n tries more pages, from FIRST=n on.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {inflateSync} from 'node:zlib';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const width = 700, height = 500;
// Painting in part is switched off for a whole browser.
const hosts = [0, 1].map(() => spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']}));
const ended = hosts.map(host => once(host, 'exit'));

// The colours of a PNG without an alpha channel.
function pixels(data) {
  const png = Buffer.from(data, 'base64'), parts = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  assert.equal(png[25], 2, 'three bytes a pixel');
  const raw = inflateSync(Buffer.concat(parts)), row = width * 3, out = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < row; x++) {
    const type = raw[y * (row + 1)], a = x < 3 ? 0 : out[y * row + x - 3], b = y ? out[(y - 1) * row + x] : 0, c = x < 3 || !y ? 0 : out[(y - 1) * row + x - 3];
    const p = Math.abs(b - c), q = Math.abs(a - c), r = Math.abs(a + b - 2 * c);
    out[y * row + x] = raw[y * (row + 1) + 1 + x] + [0, a, b, (a + b) >> 1, p <= q && p <= r ? a : q <= r ? b : c][type];
  }
  return out;
}
const random = seed => (from, to) => { seed = Math.imul(seed, 1103515245) + 12345 & 0x7fffffff; return from + Math.floor((seed >>> 8) / 0x800000 * (to - from + 1)); };
const pick = (any, list) => list[any(0, list.length - 1)];
const see = any => pick(any, ['', '', `opacity:${any(0, 100) / 100}`, `opacity:${any(1, 99) / 100}`, 'will-change:opacity', 'opacity:.5;overflow:hidden;height:40px']);
const looks = ['background:#fd8', 'background:#08f8;border-radius:9px', 'box-shadow:0 4px 12px #0005;background:#fff', 'border:3px solid teal', 'text-decoration:underline', 'letter-spacing:2px;font-style:italic', 'position:relative;top:-14px;background:#c33a', 'margin-left:7.3px;width:60.6%;background:#8c8'];
function element(any, deep) {
  let inside = `text ${any(0, 999)} jumps gy`;
  if (deep) for (let n = any(0, 3); n--;) inside += element(any, deep - 1);
  return `<div class=e style="${pick(any, looks)};${see(any)}">${inside}</div>`;
}
const change = any => {
  const at = any(0, 999), kind = any(0, 5);
  const value = [`e.style.opacity = ${any(0, 100) / 100}`, `e.style.color = 'rgb(${any(0, 255)},0,0)'`, `e.firstChild.data = 'changed ${any(0, 999)}'`, `e.style.background = 'rgb(0,${any(0, 255)},9)'`, `e.style.marginBottom = '${any(0, 9)}px'`, `e.style.width = '${any(90, 800)}px'`][kind];
  return `{ const all = document.querySelectorAll('.e'), e = all[${at} % all.length]; ${value}; }`;
};

let failed = 0;
try {
  const lines = await Promise.all(hosts.map(host => once(host.stdout, 'data')));
  const [[quick, quickCdp], [whole, wholeCdp]] = await Promise.all(lines.map(async ([line]) => {
    const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
    const context = await browser.newContext({viewport: {width, height}}), tab = await context.newPage();
    return [tab, await context.newCDPSession(tab)];
  }));
  await wholeCdp.send('Kitesurf.setPartialRaster', {enabled: false});
  const partial = async () => (await quickCdp.send('Kitesurf.getRendererInfo')).partialFramesRendered;
  const both = async body => {
    await Promise.all([quick, whole].map(tab => tab.setContent(`<!doctype html><style>body{margin:0;font:14px/1.3 Arial;background:#fafafa}</style>${body}`)));
    return async script => {
      if (script) await Promise.all([quick, whole].map(tab => tab.evaluate(script)));
      const [a, b] = (await Promise.all([quickCdp, wholeCdp].map(cdp => cdp.send('Page.captureScreenshot')))).map(shot => pixels(shot.data));
      const at = a.findIndex((v, i) => v !== b[i]);
      return at < 0 ? null : `${(at / 3 | 0) % width},${at / 3 / width | 0}: ${a.subarray(at - at % 3, at - at % 3 + 3).join()}, not ${b.subarray(at - at % 3, at - at % 3 + 3).join()}`;
    };
  };
  const check = async (name, work) => { try { await work(); console.log('ok opacity', name); } catch (e) { failed++; console.log('not ok opacity', name, e.message); } };

  await check('rows', async () => {
    const look = await both(`<style>.half{opacity:.5}</style>${Array.from({length: 60}, (_, i) => `<div id=r${i}${i === 9 ? ' class=half' : ''}>row ${i} the quick brown fox</div>`).join('')}`);
    assert.equal(await look(), null);
    for (const script of ["r3.style.color = 'red'", 'r3.style.opacity = .3', 'r3.style.opacity = .7', "r9.textContent = 'other'", 'r9.style.opacity = 0', 'r9.style.opacity = 1']) {
      const before = await partial();
      assert.equal(await look(script), null, script);
      assert.equal(await partial(), before + 1, `${script} paints a part of the page`);
    }
  });
  await check('random', async () => {
    const first = +process.env.FIRST || 1;
    let parts = 0;
    for (let seed = first; seed < first + (+process.env.SEEDS || 40); seed++) {
      const any = random(seed * 7919), body = Array.from({length: any(3, 12)}, () => element(any, 3)).join(''), look = await both(body);
      const before = await partial();
      let found = await look();
      const scripts = [];
      for (let i = 0; i < 6 && !found; i++) { scripts.push(change(any)); found = await look(scripts.at(-1)); }
      assert.equal(found, null, `seed ${seed} after ${scripts.join('\n')}: ${found}`);
      parts += await partial() - before;
    }
    assert.ok(parts > 40, `only ${parts} pictures were painted in part`);
  });
} finally {
  for (const host of hosts) host.kill();
  await Promise.race([Promise.all(ended), new Promise(done => setTimeout(done, 2000))]);
  for (const host of hosts) if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit(failed ? 1 : 0);
