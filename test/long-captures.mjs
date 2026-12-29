// A long PNG is painted and packed in strips, so that its pixels are never all
// in memory. It has to show what a whole frame shows, whatever crosses the
// strips. A transparent picture still is a whole frame, and says what is right.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {inflateSync} from 'node:zlib';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
const words = 'The quick brown fox jumps over the lazy dog. ';
const picture = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='30' height='30'%3E%3Ccircle cx='15' cy='15' r='15'/%3E%3C/svg%3E";
const drawing = (height, inside, style = '') => `<svg width=90 height=${height} viewBox="0 0 24 24" preserveAspectRatio=none style="${style}">${inside}</svg>`;
const path = '<path d="M1 1L20 3C1 9 23 17 9 23z" fill=teal stroke=red />';
const parts = {
  lists: `<ul><li>${words}<li>b</ul><ol style="list-style:lower-roman inside"><li>a<li>b</ol><ul style="list-style:'\u2192 '"><li>a</ul><ul style="list-style:url(&quot;${picture}&quot;)"><li>a<li>b</ul>`,
  drawings: drawing(300, path) + drawing(170, `<g opacity=.5>${path}</g>`) + drawing(90, path, 'overflow:visible') +
    drawing(210, `<filter id=soft x=-1 y=-1 width=3 height=3><feGaussianBlur stdDeviation=2 /></filter><g filter="url(#soft)">${path}</g>`),
  groups: ['opacity:.6', 'transform:rotate(7deg)', 'transform:translate(3px,-11px)', 'transform:perspective(400px) rotateX(20deg)', 'filter:blur(6px)', 'filter:drop-shadow(3px 30px 9px red)', 'clip-path:circle(60%)',
    'mask:linear-gradient(#000,#0000)', 'backdrop-filter:blur(5px)', 'will-change:transform'].map(style => `<div style="${style}"><ul><li>${words}<li>b</ul></div>`).join(''),
  // Its circle goes beyond the box.
  controls: '<div style="display:grid;height:31px;grid-template-columns:200px 1fr"><input type=radio checked></div><input type=checkbox checked>',
  // The rows are painted behind the cells, wherever those are.
  tables: '<table border><tr style="background:pink"><td>a<td style="position:relative;top:-90px">b<tr style="background:gold"><td>c<td style="position:relative;top:70px">d</table>',
  borders: '<div style="border:7px dotted green;height:130px"></div><div style="border:3px dashed red;border-radius:20px;height:90px"></div><div style="outline:5px dashed blue;outline-offset:20px;margin:30px">x</div>',
};
// The rows of a picture, each after its filter, which is none.
function rows(png) {
  const data = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  return inflateSync(Buffer.concat(data));
}
const page = body => `<!doctype html><meta charset=utf-8><style>html{background:#fff}body{margin:0;font:14.3px/1.37 Arial}aside{position:sticky;top:9px;width:200px;background:#fd08}nav{position:fixed;right:0;bottom:7px;height:60px;width:90px;background:#08f8}</style>${body}`;
const long = height => page(`<style>ul{margin:0}p{margin:0;height:40px}</style>${`<p>Part</p><ul>${`<li style="height:20px">${words}`.repeat(8)}</ul>`.repeat(height / 200)}`);

const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
// The most memory one of the host's own processes had.
function peak(pid = host.pid) {
  let most = 0;
  try {
    if (pid !== host.pid) most = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1] / 1024;
    for (const thread of readdirSync(`/proc/${pid}/task`)) {
      for (const child of readFileSync(`/proc/${pid}/task/${thread}/children`, 'utf8').split(' ').filter(Boolean)) most = Math.max(most, peak(child));
    }
  } catch {} // it ended
  return most;
}
let browser;
try {
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const open = async (html, deviceScaleFactor) => {
    const context = await browser.newContext({viewport: {width: 1280, height: 800}, deviceScaleFactor});
    const tab = await context.newPage();
    await tab.setContent(html);
    return [tab, await context.newCDPSession(tab), () => context.close()];
  };
  const shot = async (cdp, height, scale = 1) => Buffer.from((await cdp.send('Page.captureScreenshot',
    {captureBeyondViewport: true, clip: {x: 0, y: 0, width: 1280, height, scale}})).data, 'base64');

  const [, smallCdp, closeSmall] = await open(long(1000), 1);
  await shot(smallCdp, 800);
  const least = peak();
  await closeSmall();
  for (const [height, scale] of [[44000, 1], [30000, 2], [60000, 2]]) {
    const [, cdp, close] = await open(long(height), scale);
    const png = await shot(cdp, height);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1280 * scale, height * scale]);
    const raw = 1280 * height * scale * scale * 3 / 1048576;
    if (process.platform === 'linux') {
      const more = peak() - least;
      console.log(`${height} px at scale ${scale}: ${more | 0} MB more than a small picture, ${raw | 0} MB of pixels`);
      assert.ok(more < raw * 0.75, 'not all pixels are in memory');
    }
    await close();
  }

  // Nine times, so that strips end at different places in it.
  for (const [name, part] of Object.entries(parts)) for (const scale of [1, 1.5, 2]) {
    const [, cdp, close] = await open(page(`<nav></nav><aside>${words}</aside>` + `<div>${part}</div><p>${words}</p>`.repeat(9)), scale);
    const height = 2700 / scale;
    const strips = rows(await shot(cdp, height));
    await cdp.send('Emulation.setDefaultBackgroundColorOverride', {color: {r: 0, g: 0, b: 0, a: 0}});
    const whole = rows(await shot(cdp, height));
    const width = 1280 * scale, different = new Set();
    assert.deepEqual([strips.length, whole.length], [(width * 3 + 1) * 2700, (width * 4 + 1) * 2700]);
    for (let y = 0, a = 0, b = 0; y < 2700; y++) {
      assert.equal(strips[a++] + whole[b++], 0);
      for (const end = a + width * 3; a < end; a += 3, b += 4) if (strips[a] !== whole[b] || strips[a + 1] !== whole[b + 1] || strips[a + 2] !== whole[b + 2]) different.add(y);
    }
    assert.deepEqual([...different].slice(0, 9), [], `${name} at scale ${scale}: ${different.size} rows differ`);
    await close();
  }
  console.log(`ok   ${Object.keys(parts).length} kinds of content are the same in strips and in a whole frame`);
} finally {
  await browser?.close().catch(() => {});
  host.kill();
}
