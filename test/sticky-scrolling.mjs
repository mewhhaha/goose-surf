// Sticky boxes while the page and what is in it scroll: where they are, what is
// in them, what is hit there, and that a longer page doesn't make it slower.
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
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setViewportSize({width: 400, height: 300});

  const log = await page.evaluate(() => {
    document.head.innerHTML = `<style>
      body { margin: 0; font: 10px/20px monospace }
      section { height: 400px }
      .sticky { position: sticky; top: 0; height: 20px }
      #inner { position: sticky; top: 10px; height: 20px; width: 50px }
      #outer { height: 60px; top: 5px }
      #cut { overflow: hidden; border-radius: 4px; height: 10px; margin-top: 8px }
      #turned { transform: rotate(90deg); width: 40px; height: 20px }
      #within { display: inline-block; width: 10px; height: 10px; margin-top: 5px; vertical-align: top }
      #up { position: absolute; left: 100px; top: 30px; width: 30px; height: 10px }
      #still { position: fixed; left: 300px; top: 100px; width: 20px; height: 20px }
      #frame { will-change: transform; height: 300px }
      #apart { position: fixed; left: 200px; top: 250px; width: 20px; height: 20px }
      table { border-spacing: 0; font: inherit } th { padding: 0; width: 60px; height: 20px } td { padding: 0; height: 100px }
      th { position: sticky; top: 0 } #side { left: 0 }
      #list { overflow: auto; height: 200px; width: 200px }
      #wide { width: 500px; height: 600px }
      #nested { overflow: auto; height: 100px; width: 150px }
      #deep { height: 300px }
      #bottom { position: sticky; bottom: 0; height: 15px }
      #free { position: absolute; left: 250px; width: 20px; height: 20px }
    </style>`;
    document.body.innerHTML = `
      <section><div class=sticky id=outer><div id=inner></div><div id=cut><p id=text>text</p></div><div id=up></div><div id=still></div></div></section>
      <section><div class=sticky id=turning><div id=turned><b id=within>b</b></div></div></section>
      <div id=frame><div class=sticky id=holds><div id=apart></div></div></div>
      <table><thead><tr><th id=side>a<th id=head>b</thead><tr><td>1<td>2<tr><td>3<td>4<tr><td>5<td>6</table>
      <div id=list><div id=wide><div class=sticky id=top><input id=field value=words></div>
        <div id=nested><div id=deep><div class=sticky id=low>low</div></div></div><i id=free></i></div><div id=bottom></div></div>
      <section></section>`;
    const log = [], ids = 'outer inner cut text up still turned within holds apart side head top field nested low free bottom'.split(' ');
    const see = what => {
      log.push(`${what}: ${scrollX} ${scrollY}, list ${list.scrollLeft} ${list.scrollTop}, nested ${nested.scrollTop}`);
      log.push(ids.map(id => {
        const box = document.getElementById(id).getBoundingClientRect();
        return `${id} ${Math.round(box.x)} ${Math.round(box.y)}`;
      }).join(', '));
      const hit = [];
      for (let y = 5; y < 300; y += 40) for (const x of [15, 70, 110, 210, 260, 310]) {
        const id = document.elementFromPoint(x, y)?.id;
        if (id) hit.push(`${x},${y} ${id}`);
      }
      log.push('hit ' + hit.join(' '));
    };
    see('at first');
    scrollTo(0, 100); see('the page goes on');
    scrollTo(0, 370); see('the first ones reach the end of what they are in');
    scrollTo(0, 480); see('in the second part');
    scrollTo(0, 950); see('in the frame');
    scrollTo(0, 1200); see('in the table');
    scrollTo(0, 1500); see('at the list');
    list.scrollTop = 30; see('the list goes on');
    nested.scrollTop = 80; see('the nested one too');
    list.scrollTo(120, 90); see('the list goes on both ways');
    scrollTo(0, 1450); see('and the page back');
    list.scrollTop = 0; see('and the list');
    nested.style.height = '120px'; see('the nested one grows');
    nested.scrollTop = 200; list.scrollTo(0, 400); see('and all go on');
    scrollTo(0, 0); see('back at the start');
    return log;
  });
  assert.deepEqual(log, [
    "at first: 0 0, list 0 0, nested 0",
    "outer 0 5, inner 0 10, cut 0 33, text 0 43, up 100 35, still 300 100, turned 10 390, within 15 390, holds 0 800, apart 200 1050, side 0 1100, head 60 1100, top 0 1420, field 0 1420, nested 0 1440, low 0 1440, free 250 1540, bottom 0 1605",
    "hit 15,5 outer 70,5 outer 110,5 outer 210,5 outer 260,5 outer 310,5 outer 15,45 outer 70,45 outer 110,45 outer 210,45 outer 260,45 outer 310,45 outer",
    "the page goes on: 0 100, list 0 0, nested 0",
    "outer 0 5, inner 0 10, cut 0 33, text 0 43, up 100 35, still 300 100, turned 10 290, within 15 290, holds 0 700, apart 200 950, side 0 1000, head 60 1000, top 0 1320, field 0 1320, nested 0 1340, low 0 1340, free 250 1440, bottom 0 1505",
    "hit 15,5 outer 70,5 outer 110,5 outer 210,5 outer 260,5 outer 310,5 outer 15,45 outer 70,45 outer 110,45 outer 210,45 outer 260,45 outer 310,45 outer",
    "the first ones reach the end of what they are in: 0 370, list 0 0, nested 0",
    "outer 0 -30, inner 0 10, cut 0 -2, text 0 8, up 100 0, still 300 100, turned 10 20, within 15 20, holds 0 430, apart 200 680, side 0 730, head 60 730, top 0 1050, field 0 1050, nested 0 1070, low 0 1070, free 250 1170, bottom 0 1235",
    "hit 15,5 cut 70,5 cut 110,5 up 210,5 cut 260,5 cut 310,5 cut 15,45 turned 70,45 turning 110,45 turning 210,45 turning 260,45 turning 310,45 turning",
    "in the second part: 0 480, list 0 0, nested 0",
    "outer 0 -140, inner 0 -100, cut 0 -112, text 0 -102, up 100 -110, still 300 100, turned 10 -10, within 15 -10, holds 0 320, apart 200 570, side 0 620, head 60 620, top 0 940, field 0 940, nested 0 960, low 0 960, free 250 1060, bottom 0 1125",
    "hit 15,5 turned 70,5 turning 110,5 turning 210,5 turning 260,5 turning 310,5 turning",
    "in the frame: 0 950, list 0 0, nested 0",
    "outer 0 -610, inner 0 -570, cut 0 -582, text 0 -572, up 100 -580, still 300 100, turned 10 -180, within 15 -180, holds 0 0, apart 200 100, side 0 150, head 60 150, top 0 470, field 0 470, nested 0 490, low 0 490, free 250 590, bottom 0 655",
    "hit 15,5 holds 70,5 holds 110,5 holds 210,5 holds 260,5 holds 310,5 holds 15,45 frame 70,45 frame 110,45 frame 210,45 frame 260,45 frame 310,45 frame 15,85 frame 70,85 frame 110,85 frame 210,85 frame 260,85 frame 310,85 frame 15,125 frame 70,125 frame 110,125 frame 210,125 frame 260,125 frame 310,125 frame 15,165 side 70,165 head 110,165 head",
    "in the table: 0 1200, list 0 0, nested 0",
    "outer 0 -860, inner 0 -820, cut 0 -832, text 0 -822, up 100 -830, still 300 100, turned 10 -430, within 15 -430, holds 0 -120, apart 200 -150, side 0 0, head 60 0, top 0 220, field 0 220, nested 0 240, low 0 240, free 250 340, bottom 0 405",
    "hit 15,5 side 70,5 head 110,5 head 15,245 low 70,245 low 110,245 low 15,285 deep 70,285 deep 110,285 deep",
    "at the list: 0 1500, list 0 0, nested 0",
    "outer 0 -1160, inner 0 -1120, cut 0 -1132, text 0 -1122, up 100 -1130, still 300 100, turned 10 -730, within 15 -730, holds 0 -420, apart 200 -450, side 0 -100, head 60 -100, top 0 -80, field 0 -80, nested 0 -60, low 0 -60, free 250 40, bottom 0 105",
    "hit 15,5 deep 70,5 deep 110,5 deep 15,45 wide 70,45 wide 110,45 wide 260,45 free 15,85 wide 70,85 wide 110,85 wide",
    "the list goes on: 0 1500, list 0 30, nested 0",
    "outer 0 -1160, inner 0 -1120, cut 0 -1132, text 0 -1122, up 100 -1130, still 300 100, turned 10 -730, within 15 -730, holds 0 -420, apart 200 -450, side 0 -100, head 60 -100, top 0 -80, field 0 -80, nested 0 -90, low 0 -90, free 250 40, bottom 0 105",
    "hit 15,5 deep 70,5 deep 110,5 deep 15,45 wide 70,45 wide 110,45 wide 260,45 free 15,85 wide 70,85 wide 110,85 wide",
    "the nested one too: 0 1500, list 0 30, nested 80",
    "outer 0 -1160, inner 0 -1120, cut 0 -1132, text 0 -1122, up 100 -1130, still 300 100, turned 10 -730, within 15 -730, holds 0 -420, apart 200 -450, side 0 -100, head 60 -100, top 0 -80, field 0 -80, nested 0 -90, low 0 -90, free 250 40, bottom 0 105",
    "hit 15,5 deep 70,5 deep 110,5 deep 15,45 wide 70,45 wide 110,45 wide 260,45 free 15,85 wide 70,85 wide 110,85 wide",
    "the list goes on both ways: 0 1500, list 120 90, nested 80",
    "outer 0 -1160, inner 0 -1120, cut 0 -1132, text 0 -1122, up 100 -1130, still 300 100, turned 10 -730, within 15 -730, holds 0 -420, apart 200 -450, side 0 -100, head 60 -100, top -120 -80, field -120 -80, nested -120 -150, low -120 -150, free 250 40, bottom -120 105",
    "hit 15,5 wide 70,5 wide 110,5 wide 15,45 wide 70,45 wide 110,45 wide 260,45 free 15,85 wide 70,85 wide 110,85 wide",
    "and the page back: 0 1450, list 120 90, nested 80",
    "outer 0 -1110, inner 0 -1070, cut 0 -1082, text 0 -1072, up 100 -1080, still 300 100, turned 10 -680, within 15 -680, holds 0 -370, apart 200 -400, side 0 -50, head 60 -50, top -120 -30, field -120 -30, nested -120 -100, low -120 -100, free 250 90, bottom -120 155",
    "hit 15,5 wide 70,5 wide 110,5 wide 15,45 wide 70,45 wide 110,45 wide 15,85 wide 70,85 wide 110,85 wide 15,125 wide 70,125 wide 110,125 wide 15,165 bottom 70,165 bottom 110,165 wide",
    "and the list: 0 1450, list 120 0, nested 80",
    "outer 0 -1110, inner 0 -1070, cut 0 -1082, text 0 -1072, up 100 -1080, still 300 100, turned 10 -680, within 15 -680, holds 0 -370, apart 200 -400, side 0 -50, head 60 -50, top -120 -30, field -120 -30, nested -120 -10, low -120 -10, free 250 90, bottom -120 155",
    "hit 15,5 low 70,5 wide 110,5 wide 15,45 deep 70,45 wide 110,45 wide 15,85 deep 70,85 wide 110,85 wide 15,125 wide 70,125 wide 110,125 wide 15,165 bottom 70,165 bottom 110,165 wide",
    "the nested one grows: 0 1450, list 120 0, nested 80",
    "outer 0 -1110, inner 0 -1070, cut 0 -1082, text 0 -1072, up 100 -1080, still 300 100, turned 10 -680, within 15 -680, holds 0 -370, apart 200 -400, side 0 -50, head 60 -50, top -120 -30, field -120 -30, nested -120 -10, low -120 -10, free 250 110, bottom -120 155",
    "hit 15,5 low 70,5 wide 110,5 wide 15,45 deep 70,45 wide 110,45 wide 15,85 deep 70,85 wide 110,85 wide 15,125 wide 70,125 wide 110,125 wide 260,125 free 15,165 bottom 70,165 bottom 110,165 wide",
    "and all go on: 0 1450, list 0 400, nested 180",
    "outer 0 -1110, inner 0 -1070, cut 0 -1082, text 0 -1072, up 100 -1080, still 300 100, turned 10 -680, within 15 -680, holds 0 -370, apart 200 -400, side 0 -50, head 60 -50, top 0 -30, field 0 -30, nested 0 -410, low 0 -410, free 250 110, bottom 0 155",
    "hit 15,5 wide 70,5 wide 110,5 wide 15,45 wide 70,45 wide 110,45 wide 15,85 wide 70,85 wide 110,85 wide 15,125 wide 70,125 wide 110,125 wide 260,125 free 15,165 bottom 70,165 bottom 110,165 bottom",
    "back at the start: 0 0, list 0 400, nested 180",
    "outer 0 5, inner 0 10, cut 0 33, text 0 43, up 100 35, still 300 100, turned 10 390, within 15 390, holds 0 800, apart 200 1050, side 0 1100, head 60 1100, top 0 1420, field 0 1420, nested 0 1040, low 0 1040, free 250 1560, bottom 0 1605",
    "hit 15,5 outer 70,5 outer 110,5 outer 210,5 outer 260,5 outer 310,5 outer 15,45 outer 70,45 outer 110,45 outer 210,45 outer 260,45 outer 310,45 outer",
  ]);

  // The same scrolling, also of a page or list with sixteen times as many rows.
  // The best of three, so that a pause elsewhere doesn't count.
  const costs = await page.evaluate(() => {
    const rows = count => '<tr><td>one<td>two<td>three</tr>'.repeat(count);
    const pages = {
      'a table with a sticky head': count => { document.body.innerHTML = `<table><thead><tr><th>a<th>b<th>c</thead>${rows(count)}</table>`; return [document.scrollingElement, document.querySelector('th')]; },
      'a list with sticky titles': count => {
        document.body.innerHTML = `<div id=list>${('<section style="height: auto"><h4 class=sticky>title</h4>' + '<div>row</div>'.repeat(20) + '</section>').repeat(count / 20)}</div>`;
        return [list, document.querySelector('h4')];
      },
    };
    return Object.entries(pages).map(([name, make]) => [name, ...[400, 6400].map(count => {
      const [scroller, box] = make(count);
      let best = Infinity;
      box.getBoundingClientRect();
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        for (let k = 0; k < 40; k++) { scroller.scrollTop = 50 + k * 40; box.getBoundingClientRect(); }
        best = Math.min(best, performance.now() - start);
      }
      return best;
    })]);
  });
  for (const [name, few, many] of costs) {
    console.log(`${name}: ${few.toFixed(1)} ms for 400 rows, ${many.toFixed(1)} ms for 6400`);
    assert.ok(many < 8 * Math.max(few, 2), `${name} takes ${many} ms to scroll with 6400 rows, ${few} ms with 400`);
  }
  console.log('ok sticky scrolling');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
