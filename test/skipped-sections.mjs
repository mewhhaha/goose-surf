// Sections with content-visibility:auto: which of them are skipped while the
// page scrolls and changes, what the page can say of what is in them, and that
// a long page of them scrolls without laying all of it out again.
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
  await page.setContent('<!doctype html><body></body>');

  const log = await page.evaluate(async () => {
    document.head.innerHTML = `<style>
      body { margin: 0; font: 10px/20px monospace }
      section { content-visibility: auto; contain-intrinsic-size: auto 150px }
      p { margin: 0; height: 30px }
    </style>`;
    document.body.innerHTML = '<div style="display: flex"><p>a</p><p>b</p></div>' + Array.from({length: 40}, (_, i) =>
      `<section id=s${i}><p>one</p><p>two</p><div style="display: flex"><p>three</p><p>four</p></div><p>five</p><p>six</p></section>`).join('');
    const log = [], at = i => document.getElementById('s' + i);
    const settle = async () => {
      for (let i = 0, same = 0, was = ''; i < 60 && same < 4; i++) {
        await new Promise(requestAnimationFrame);
        await new Promise(done => setTimeout(done));
        const now = `${document.documentElement.scrollHeight} ${scrollY}`;
        same = now === was ? same + 1 : 0;
        was = now;
      }
    };
    // How far off a section has to be to be skipped differs between browsers.
    // Each is told by where it is, its height, where the last box in it is, and
    // whether that is skipped, if it shows or is more than four screens off.
    const see = async what => {
      await settle();
      log.push(`${what}: at ${scrollY} of ${document.documentElement.scrollHeight}`);
      log.push([...document.querySelectorAll('section')].map(s => {
        const own = s.getBoundingClientRect(), last = s.lastChild.getBoundingClientRect();
        const near = own.bottom > 0 && own.top < innerHeight, far = own.bottom < -1200 || own.top > 1500;
        const state = near || far ? s.lastChild.checkVisibility({contentVisibilityAuto: true}) ? ' shown' : ' skipped' : '';
        return `${s.id} ${own.y} ${own.height} ${last.y - own.y}${state}`;
      }).join(', '));
      log.push('hit ' + [5, 105, 205, 295].map(y => document.elementFromPoint(20, y)?.closest('section')?.id).join(' '));
    };
    await see('at first');
    for (const y of [150, 2500, 9000, 0]) { scrollTo(0, y); await see('to ' + y); }
    at(0).firstChild.style.height = '70px'; await see('a shown one grows');
    at(30).firstChild.style.height = '70px'; await see('what is in a skipped one grows');
    scrollTo(0, 4300); await see('there it is');
    scrollTo(0, 0); await see('and back');
    at(35).style.containIntrinsicSize = '60px'; await see('another size to go by');
    at(1).style.contentVisibility = 'hidden'; at(33).style.contentVisibility = 'visible'; await see('one hidden, one always shown');
    at(1).style.contentVisibility = ''; at(2).remove(); at(34).remove(); await see('two less');
    at(30).before(at(0)); await see('a shown one moves far off');
    at(31).append(document.createElement('hr')); at(31).lastChild.focus(); at(31).scrollIntoView(); await see('one comes into view');
    return log;
  });
  if (process.env.SHOW) console.log(log.map(line => `    ${JSON.stringify(line)},`).join('\n'));
  assert.deepEqual(log, [
    "at first: at 0 of 6030",
    "s0 30 150 120 shown, s1 180 150 120 shown, s2 330 150 120, s3 480 150 120, s4 630 150 120, s5 780 150 120, s6 930 150 120, s7 1080 150 120, s8 1230 150 120, s9 1380 150 120, s10 1530 150 120 skipped, s11 1680 150 120 skipped, s12 1830 150 120 skipped, s13 1980 150 120 skipped, s14 2130 150 120 skipped, s15 2280 150 120 skipped, s16 2430 150 120 skipped, s17 2580 150 120 skipped, s18 2730 150 120 skipped, s19 2880 150 120 skipped, s20 3030 150 120 skipped, s21 3180 150 120 skipped, s22 3330 150 120 skipped, s23 3480 150 120 skipped, s24 3630 150 120 skipped, s25 3780 150 120 skipped, s26 3930 150 120 skipped, s27 4080 150 120 skipped, s28 4230 150 120 skipped, s29 4380 150 120 skipped, s30 4530 150 120 skipped, s31 4680 150 120 skipped, s32 4830 150 120 skipped, s33 4980 150 120 skipped, s34 5130 150 120 skipped, s35 5280 150 120 skipped, s36 5430 150 120 skipped, s37 5580 150 120 skipped, s38 5730 150 120 skipped, s39 5880 150 120 skipped",
    "hit  s0 s1 s1",
    "to 150: at 150 of 6030",
    "s0 -120 150 120 shown, s1 30 150 120 shown, s2 180 150 120 shown, s3 330 150 120, s4 480 150 120, s5 630 150 120, s6 780 150 120, s7 930 150 120, s8 1080 150 120, s9 1230 150 120, s10 1380 150 120, s11 1530 150 120 skipped, s12 1680 150 120 skipped, s13 1830 150 120 skipped, s14 1980 150 120 skipped, s15 2130 150 120 skipped, s16 2280 150 120 skipped, s17 2430 150 120 skipped, s18 2580 150 120 skipped, s19 2730 150 120 skipped, s20 2880 150 120 skipped, s21 3030 150 120 skipped, s22 3180 150 120 skipped, s23 3330 150 120 skipped, s24 3480 150 120 skipped, s25 3630 150 120 skipped, s26 3780 150 120 skipped, s27 3930 150 120 skipped, s28 4080 150 120 skipped, s29 4230 150 120 skipped, s30 4380 150 120 skipped, s31 4530 150 120 skipped, s32 4680 150 120 skipped, s33 4830 150 120 skipped, s34 4980 150 120 skipped, s35 5130 150 120 skipped, s36 5280 150 120 skipped, s37 5430 150 120 skipped, s38 5580 150 120 skipped, s39 5730 150 120 skipped",
    "hit s0 s1 s2 s2",
    "to 2500: at 2500 of 6030",
    "s0 -2470 150 120 skipped, s1 -2320 150 120 skipped, s2 -2170 150 120 skipped, s3 -2020 150 120 skipped, s4 -1870 150 120 skipped, s5 -1720 150 120 skipped, s6 -1570 150 120 skipped, s7 -1420 150 120 skipped, s8 -1270 150 120, s9 -1120 150 120, s10 -970 150 120, s11 -820 150 120, s12 -670 150 120, s13 -520 150 120, s14 -370 150 120, s15 -220 150 120, s16 -70 150 120 shown, s17 80 150 120 shown, s18 230 150 120 shown, s19 380 150 120, s20 530 150 120, s21 680 150 120, s22 830 150 120, s23 980 150 120, s24 1130 150 120, s25 1280 150 120, s26 1430 150 120, s27 1580 150 120 skipped, s28 1730 150 120 skipped, s29 1880 150 120 skipped, s30 2030 150 120 skipped, s31 2180 150 120 skipped, s32 2330 150 120 skipped, s33 2480 150 120 skipped, s34 2630 150 120 skipped, s35 2780 150 120 skipped, s36 2930 150 120 skipped, s37 3080 150 120 skipped, s38 3230 150 120 skipped, s39 3380 150 120 skipped",
    "hit s16 s17 s17 s18",
    "to 9000: at 5730 of 6030",
    "s0 -5700 150 120 skipped, s1 -5550 150 120 skipped, s2 -5400 150 120 skipped, s3 -5250 150 120 skipped, s4 -5100 150 120 skipped, s5 -4950 150 120 skipped, s6 -4800 150 120 skipped, s7 -4650 150 120 skipped, s8 -4500 150 120 skipped, s9 -4350 150 120 skipped, s10 -4200 150 120 skipped, s11 -4050 150 120 skipped, s12 -3900 150 120 skipped, s13 -3750 150 120 skipped, s14 -3600 150 120 skipped, s15 -3450 150 120 skipped, s16 -3300 150 120 skipped, s17 -3150 150 120 skipped, s18 -3000 150 120 skipped, s19 -2850 150 120 skipped, s20 -2700 150 120 skipped, s21 -2550 150 120 skipped, s22 -2400 150 120 skipped, s23 -2250 150 120 skipped, s24 -2100 150 120 skipped, s25 -1950 150 120 skipped, s26 -1800 150 120 skipped, s27 -1650 150 120 skipped, s28 -1500 150 120 skipped, s29 -1350 150 120, s30 -1200 150 120, s31 -1050 150 120, s32 -900 150 120, s33 -750 150 120, s34 -600 150 120, s35 -450 150 120, s36 -300 150 120, s37 -150 150 120, s38 0 150 120 shown, s39 150 150 120 shown",
    "hit s38 s38 s39 s39",
    "to 0: at 0 of 6030",
    "s0 30 150 120 shown, s1 180 150 120 shown, s2 330 150 120, s3 480 150 120, s4 630 150 120, s5 780 150 120, s6 930 150 120, s7 1080 150 120, s8 1230 150 120, s9 1380 150 120, s10 1530 150 120 skipped, s11 1680 150 120 skipped, s12 1830 150 120 skipped, s13 1980 150 120 skipped, s14 2130 150 120 skipped, s15 2280 150 120 skipped, s16 2430 150 120 skipped, s17 2580 150 120 skipped, s18 2730 150 120 skipped, s19 2880 150 120 skipped, s20 3030 150 120 skipped, s21 3180 150 120 skipped, s22 3330 150 120 skipped, s23 3480 150 120 skipped, s24 3630 150 120 skipped, s25 3780 150 120 skipped, s26 3930 150 120 skipped, s27 4080 150 120 skipped, s28 4230 150 120 skipped, s29 4380 150 120 skipped, s30 4530 150 120 skipped, s31 4680 150 120 skipped, s32 4830 150 120 skipped, s33 4980 150 120 skipped, s34 5130 150 120 skipped, s35 5280 150 120 skipped, s36 5430 150 120 skipped, s37 5580 150 120 skipped, s38 5730 150 120 skipped, s39 5880 150 120 skipped",
    "hit  s0 s1 s1",
    "a shown one grows: at 0 of 6070",
    "s0 30 190 160 shown, s1 220 150 120 shown, s2 370 150 120, s3 520 150 120, s4 670 150 120, s5 820 150 120, s6 970 150 120, s7 1120 150 120, s8 1270 150 120, s9 1420 150 120, s10 1570 150 120 skipped, s11 1720 150 120 skipped, s12 1870 150 120 skipped, s13 2020 150 120 skipped, s14 2170 150 120 skipped, s15 2320 150 120 skipped, s16 2470 150 120 skipped, s17 2620 150 120 skipped, s18 2770 150 120 skipped, s19 2920 150 120 skipped, s20 3070 150 120 skipped, s21 3220 150 120 skipped, s22 3370 150 120 skipped, s23 3520 150 120 skipped, s24 3670 150 120 skipped, s25 3820 150 120 skipped, s26 3970 150 120 skipped, s27 4120 150 120 skipped, s28 4270 150 120 skipped, s29 4420 150 120 skipped, s30 4570 150 120 skipped, s31 4720 150 120 skipped, s32 4870 150 120 skipped, s33 5020 150 120 skipped, s34 5170 150 120 skipped, s35 5320 150 120 skipped, s36 5470 150 120 skipped, s37 5620 150 120 skipped, s38 5770 150 120 skipped, s39 5920 150 120 skipped",
    "hit  s0 s0 s1",
    "what is in a skipped one grows: at 0 of 6070",
    "s0 30 190 160 shown, s1 220 150 120 shown, s2 370 150 120, s3 520 150 120, s4 670 150 120, s5 820 150 120, s6 970 150 120, s7 1120 150 120, s8 1270 150 120, s9 1420 150 120, s10 1570 150 120 skipped, s11 1720 150 120 skipped, s12 1870 150 120 skipped, s13 2020 150 120 skipped, s14 2170 150 120 skipped, s15 2320 150 120 skipped, s16 2470 150 120 skipped, s17 2620 150 120 skipped, s18 2770 150 120 skipped, s19 2920 150 120 skipped, s20 3070 150 120 skipped, s21 3220 150 120 skipped, s22 3370 150 120 skipped, s23 3520 150 120 skipped, s24 3670 150 120 skipped, s25 3820 150 120 skipped, s26 3970 150 120 skipped, s27 4120 150 120 skipped, s28 4270 150 120 skipped, s29 4420 150 120 skipped, s30 4570 150 160 skipped, s31 4720 150 120 skipped, s32 4870 150 120 skipped, s33 5020 150 120 skipped, s34 5170 150 120 skipped, s35 5320 150 120 skipped, s36 5470 150 120 skipped, s37 5620 150 120 skipped, s38 5770 150 120 skipped, s39 5920 150 120 skipped",
    "hit  s0 s0 s1",
    "there it is: at 4300 of 6110",
    "s0 -4270 190 160 skipped, s1 -4080 150 120 skipped, s2 -3930 150 120 skipped, s3 -3780 150 120 skipped, s4 -3630 150 120 skipped, s5 -3480 150 120 skipped, s6 -3330 150 120 skipped, s7 -3180 150 120 skipped, s8 -3030 150 120 skipped, s9 -2880 150 120 skipped, s10 -2730 150 120 skipped, s11 -2580 150 120 skipped, s12 -2430 150 120 skipped, s13 -2280 150 120 skipped, s14 -2130 150 120 skipped, s15 -1980 150 120 skipped, s16 -1830 150 120 skipped, s17 -1680 150 120 skipped, s18 -1530 150 120 skipped, s19 -1380 150 120 skipped, s20 -1230 150 120, s21 -1080 150 120, s22 -930 150 120, s23 -780 150 120, s24 -630 150 120, s25 -480 150 120, s26 -330 150 120, s27 -180 150 120, s28 -30 150 120 shown, s29 120 150 120 shown, s30 270 190 160 shown, s31 460 150 120, s32 610 150 120, s33 760 150 120, s34 910 150 120, s35 1060 150 120, s36 1210 150 120, s37 1360 150 120, s38 1510 150 120 skipped, s39 1660 150 120 skipped",
    "hit s28 s28 s29 s30",
    "and back: at 0 of 6110",
    "s0 30 190 160 shown, s1 220 150 120 shown, s2 370 150 120, s3 520 150 120, s4 670 150 120, s5 820 150 120, s6 970 150 120, s7 1120 150 120, s8 1270 150 120, s9 1420 150 120, s10 1570 150 120 skipped, s11 1720 150 120 skipped, s12 1870 150 120 skipped, s13 2020 150 120 skipped, s14 2170 150 120 skipped, s15 2320 150 120 skipped, s16 2470 150 120 skipped, s17 2620 150 120 skipped, s18 2770 150 120 skipped, s19 2920 150 120 skipped, s20 3070 150 120 skipped, s21 3220 150 120 skipped, s22 3370 150 120 skipped, s23 3520 150 120 skipped, s24 3670 150 120 skipped, s25 3820 150 120 skipped, s26 3970 150 120 skipped, s27 4120 150 120 skipped, s28 4270 150 120 skipped, s29 4420 150 120 skipped, s30 4570 190 160 skipped, s31 4760 150 120 skipped, s32 4910 150 120 skipped, s33 5060 150 120 skipped, s34 5210 150 120 skipped, s35 5360 150 120 skipped, s36 5510 150 120 skipped, s37 5660 150 120 skipped, s38 5810 150 120 skipped, s39 5960 150 120 skipped",
    "hit  s0 s0 s1",
    "another size to go by: at 0 of 6110",
    "s0 30 190 160 shown, s1 220 150 120 shown, s2 370 150 120, s3 520 150 120, s4 670 150 120, s5 820 150 120, s6 970 150 120, s7 1120 150 120, s8 1270 150 120, s9 1420 150 120, s10 1570 150 120 skipped, s11 1720 150 120 skipped, s12 1870 150 120 skipped, s13 2020 150 120 skipped, s14 2170 150 120 skipped, s15 2320 150 120 skipped, s16 2470 150 120 skipped, s17 2620 150 120 skipped, s18 2770 150 120 skipped, s19 2920 150 120 skipped, s20 3070 150 120 skipped, s21 3220 150 120 skipped, s22 3370 150 120 skipped, s23 3520 150 120 skipped, s24 3670 150 120 skipped, s25 3820 150 120 skipped, s26 3970 150 120 skipped, s27 4120 150 120 skipped, s28 4270 150 120 skipped, s29 4420 150 120 skipped, s30 4570 190 160 skipped, s31 4760 150 120 skipped, s32 4910 150 120 skipped, s33 5060 150 120 skipped, s34 5210 150 120 skipped, s35 5360 150 120 skipped, s36 5510 150 120 skipped, s37 5660 150 120 skipped, s38 5810 150 120 skipped, s39 5960 150 120 skipped",
    "hit  s0 s0 s1",
    "one hidden, one always shown: at 0 of 6110",
    "s0 30 190 160 shown, s1 220 150 120 skipped, s2 370 150 120, s3 520 150 120, s4 670 150 120, s5 820 150 120, s6 970 150 120, s7 1120 150 120, s8 1270 150 120, s9 1420 150 120, s10 1570 150 120 skipped, s11 1720 150 120 skipped, s12 1870 150 120 skipped, s13 2020 150 120 skipped, s14 2170 150 120 skipped, s15 2320 150 120 skipped, s16 2470 150 120 skipped, s17 2620 150 120 skipped, s18 2770 150 120 skipped, s19 2920 150 120 skipped, s20 3070 150 120 skipped, s21 3220 150 120 skipped, s22 3370 150 120 skipped, s23 3520 150 120 skipped, s24 3670 150 120 skipped, s25 3820 150 120 skipped, s26 3970 150 120 skipped, s27 4120 150 120 skipped, s28 4270 150 120 skipped, s29 4420 150 120 skipped, s30 4570 190 160 skipped, s31 4760 150 120 skipped, s32 4910 150 120 skipped, s33 5060 150 120 shown, s34 5210 150 120 skipped, s35 5360 150 120 skipped, s36 5510 150 120 skipped, s37 5660 150 120 skipped, s38 5810 150 120 skipped, s39 5960 150 120 skipped",
    "hit  s0 s0 s1",
    "two less: at 0 of 5810",
    "s0 30 190 160 shown, s1 220 150 120 shown, s3 370 150 120, s4 520 150 120, s5 670 150 120, s6 820 150 120, s7 970 150 120, s8 1120 150 120, s9 1270 150 120, s10 1420 150 120, s11 1570 150 120 skipped, s12 1720 150 120 skipped, s13 1870 150 120 skipped, s14 2020 150 120 skipped, s15 2170 150 120 skipped, s16 2320 150 120 skipped, s17 2470 150 120 skipped, s18 2620 150 120 skipped, s19 2770 150 120 skipped, s20 2920 150 120 skipped, s21 3070 150 120 skipped, s22 3220 150 120 skipped, s23 3370 150 120 skipped, s24 3520 150 120 skipped, s25 3670 150 120 skipped, s26 3820 150 120 skipped, s27 3970 150 120 skipped, s28 4120 150 120 skipped, s29 4270 150 120 skipped, s30 4420 190 160 skipped, s31 4610 150 120 skipped, s32 4760 150 120 skipped, s33 4910 150 120 shown, s35 5060 150 120 skipped, s36 5210 150 120 skipped, s37 5360 150 120 skipped, s38 5510 150 120 skipped, s39 5660 150 120 skipped",
    "hit  s0 s0 s1",
    "a shown one moves far off: at 0 of 5810",
    "s1 30 150 120 shown, s3 180 150 120 shown, s4 330 150 120, s5 480 150 120, s6 630 150 120, s7 780 150 120, s8 930 150 120, s9 1080 150 120, s10 1230 150 120, s11 1380 150 120, s12 1530 150 120 skipped, s13 1680 150 120 skipped, s14 1830 150 120 skipped, s15 1980 150 120 skipped, s16 2130 150 120 skipped, s17 2280 150 120 skipped, s18 2430 150 120 skipped, s19 2580 150 120 skipped, s20 2730 150 120 skipped, s21 2880 150 120 skipped, s22 3030 150 120 skipped, s23 3180 150 120 skipped, s24 3330 150 120 skipped, s25 3480 150 120 skipped, s26 3630 150 120 skipped, s27 3780 150 120 skipped, s28 3930 150 120 skipped, s29 4080 150 120 skipped, s0 4230 190 160 skipped, s30 4420 190 160 skipped, s31 4610 150 120 skipped, s32 4760 150 120 skipped, s33 4910 150 120 shown, s35 5060 150 120 skipped, s36 5210 150 120 skipped, s37 5360 150 120 skipped, s38 5510 150 120 skipped, s39 5660 150 120 skipped",
    "hit  s1 s3 s3",
    "one comes into view: at 4610 of 5822",
    "s1 -4580 150 120 skipped, s3 -4430 150 120 skipped, s4 -4280 150 120 skipped, s5 -4130 150 120 skipped, s6 -3980 150 120 skipped, s7 -3830 150 120 skipped, s8 -3680 150 120 skipped, s9 -3530 150 120 skipped, s10 -3380 150 120 skipped, s11 -3230 150 120 skipped, s12 -3080 150 120 skipped, s13 -2930 150 120 skipped, s14 -2780 150 120 skipped, s15 -2630 150 120 skipped, s16 -2480 150 120 skipped, s17 -2330 150 120 skipped, s18 -2180 150 120 skipped, s19 -2030 150 120 skipped, s20 -1880 150 120 skipped, s21 -1730 150 120 skipped, s22 -1580 150 120 skipped, s23 -1430 150 120 skipped, s24 -1280 150 120, s25 -1130 150 120, s26 -980 150 120, s27 -830 150 120, s28 -680 150 120, s29 -530 150 120, s0 -380 190 160, s30 -190 190 160, s31 0 162 155 shown, s32 162 150 120 shown, s33 312 150 120, s35 462 150 120, s36 612 150 120, s37 762 150 120, s38 912 150 120, s39 1062 150 120",
    "hit s31 s31 s32 s32",
  ]);

  // A step of scrolling next to a new layout of the page. The middle one of
  // some, since not every step brings a section near.
  const [step, all] = await page.evaluate(async () => {
    document.head.innerHTML = '<style>section { content-visibility: auto; contain-intrinsic-size: auto 200px }</style>';
    document.body.innerHTML = `<section><h3>title</h3>${`<p>${'some words of a long text '.repeat(12)}</p>`.repeat(2)}</section>`.repeat(1500);
    const frame = () => new Promise(done => requestAnimationFrame(() => setTimeout(done)));
    const steps = [], whole = [];
    for (let i = 0; i < 6; i++) await frame();
    for (let i = 0; i < 12; i++) {
      await frame();
      const from = performance.now();
      scrollTo(0, 300 + i * 600);
      await frame();
      steps.push(performance.now() - from);
    }
    for (let i = 0; i < 5; i++) {
      const from = performance.now();
      document.body.style.zoom = 1 + i % 2 / 10;
      document.body.offsetHeight;
      whole.push(performance.now() - from);
    }
    return [steps, whole].map(list => list.sort((a, b) => a - b)[list.length >> 1]);
  });
  console.log(`a step takes ${step.toFixed(1)} ms, the whole page ${all.toFixed(1)}`);
  assert.ok(step < all / 2, `a step of scrolling takes ${step} ms, a layout of the whole page ${all}`);
  console.log('ok skipped sections');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
