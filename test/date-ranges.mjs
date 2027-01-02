// Ranges of dates and times are written as each language does: which fields the two sides share, and the dash
// between them. The expected texts are Chromium's.
//   [KS_HOST=out/ks-serve] node test/date-ranges.mjs
//   CHROMIUM=/path/to/chromium node test/date-ranges.mjs --chromium     (checks the expectations)
// The Node host has Node's data for languages, which can differ from Chromium's, so there Node tells what to expect.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium'), native = process.env.KS_HOST;

// Days of a month, months, years, days without a year, a style, times of a morning, times across noon and times of a day.
const RANGES = {
  en:'Jan 3 – 15, 2024 | Jan 3 – Mar 13, 2024 | Jan 3, 2024 – Nov 20, 2025 | January 3 – 15 | 1/3/24 – 3/13/24 | 9:05 – 11:30 AM | 9:05 AM – 2:30 PM | Jan 3, 2024, 9:05 – 11:30 AM',
  'en-GB':'3 – 15 Jan 2024 | 3 Jan – 13 Mar 2024 | 3 Jan 2024 – 20 Nov 2025 | 3 – 15 January | 03/01/2024 – 13/03/2024 | 09:05–11:30 | 9:05 am – 2:30 pm | 3 Jan 2024, 09:05–11:30',
  'en-CA':'Jan 3–15, 2024 | Jan 3–Mar 13, 2024 | Jan 3, 2024–Nov 20, 2025 | January 3–15 | 1/3/2024–3/13/2024 | 9:05–11:30 a.m. | 9:05 a.m.–2:30 p.m. | Jan 3, 2024, 9:05–11:30 a.m.',
  'en-IN':'3–15 Jan 2024 | 3 Jan – 13 Mar 2024 | 3 Jan 2024 – 20 Nov 2025 | 3–15 January | 03/01/24 – 13/03/24 | 9:05 – 11:30 am | 9:05 am – 2:30 pm | 3 Jan 2024, 9:05 – 11:30 am',
  fr:'3–15 janv. 2024 | 3 janv. – 13 mars 2024 | 3 janv. 2024 – 20 nov. 2025 | 3–15 janvier | 03/01/2024 – 13/03/2024 | 09:05 – 11:30 | 9:05 AM – 2:30 PM | 3 janv. 2024, 09:05 – 11:30',
  de:'3.–15. Jan. 2024 | 3. Jan. – 13. März 2024 | 3. Jan. 2024 – 20. Nov. 2025 | 3.–15. Januar | 03.01. – 13.03.24 | 09:05–11:30 Uhr | 9:05 AM – 2:30 PM | 3. Jan. 2024, 09:05–11:30 Uhr',
  es:'3–15 ene 2024 | 3 ene – 13 mar 2024 | 3 ene 2024 – 20 nov 2025 | 3–15 de enero | 3/1/24 – 13/3/24 | 9:05–11:30 | 9:05 a. m. – 2:30 p. m. | 3 ene 2024, 9:05–11:30',
  it:'03–15 gen 2024 | 03 gen – 13 mar 2024 | 03 gen 2024 – 20 nov 2025 | 03–15 gennaio | 03/01/24 – 13/03/24 | 09:05–11:30 | 9:05 AM – 2:30 PM | 3 gen 2024, 09:05–11:30',
  pt:'3 – 15 de jan. de 2024 | 3 de jan. – 13 de mar. de 2024 | 3 de jan. de 2024 – 20 de nov. de 2025 | 3 – 15 de janeiro | 03/01/2024 – 13/03/2024 | 09:05 – 11:30 | 9:05 AM – 2:30 PM | 3 de jan. de 2024 09:05 – 11:30',
  'pt-PT':'03/01/2024 – 15/01/2024 | 03/01/2024 – 13/03/2024 | 03/01/2024 – 20/11/2025 | 3–15 de janeiro | 03/01/24 – 13/03/24 | 09:05 – 11:30 | 9:05 a.m. – 2:30 p.m. | 3/01/2024, 09:05 – 11:30',
  sv:'3–15 jan. 2024 | 3 jan.–13 mars 2024 | 3 jan. 2024–20 nov. 2025 | 3–15 januari | 2024-01-03–03-13 | 09:05–11:30 | 9:05 fm–2:30 em | 3 jan. 2024 09:05–11:30',
  ja:'2024/01/03～2024/01/15 | 2024/01/03～2024/03/13 | 2024/01/03～2025/11/20 | 01/03～01/15 | 2024/01/03～2024/03/13 | 9時05分～11時30分 | 午前9時05分～午後2時30分 | 2024/1/3 9時05分～11時30分',
  zh:'2024/1/3 – 2024/1/15 | 2024/1/3 – 2024/3/13 | 2024/1/3 – 2025/11/20 | 1/3 – 1/15 | 2024/1/3 – 2024/3/13 | 09:05–11:30 | 上午9:05至下午2:30 | 2024/1/3 09:05–11:30',
  'zh-TW':'2024/1/3至2024/1/15 | 2024/1/3至2024/3/13 | 2024/1/3至2025/11/20 | 1/3至1/15 | 2024/1/3至2024/3/13 | 上午9:05至11:30 | 上午9:05至下午2:30 | 2024/1/3 上午9:05至11:30',
  ko:'2024년 1월 3일 ~ 15일 | 2024년 1월 3일~3월 13일 | 2024년 1월 3일~2025년 11월 20일 | 1월 3일~15일 | 24. 1. 3. ~ 24. 3. 13. | 오전 9:05~11:30 | 오전 9:05 ~ 오후 2:30 | 2024년 1월 3일 오전 9:05~11:30',
  ar:'3–15 يناير 2024 | 3 يناير – 13 مارس 2024 | 3 يناير 2024 – 20 نوفمبر 2025 | 3–15 يناير | 3‏/1‏/2024 – 13‏/3‏/2024 | 9:05–11:30 ص | 9:05 ص – 2:30 م | 3 يناير 2024، 9:05–11:30 ص',
  he:'3–15 בינו׳ 2024 | 3 ינו׳ – 13 מרץ 2024 | 3 ינו׳ 2024 – 20 נוב׳ 2025 | 3–15 בינואר | 3.1.2024 – 13.3.2024 | 9:05–11:30 | 9:05 AM – 2:30 PM | 3 בינו׳ 2024, 9:05–11:30',
  nl:'3–15 jan 2024 | 3 jan – 13 mrt 2024 | 3 jan 2024 – 20 nov 2025 | 3–15 januari | 03-01-2024 – 13-03-2024 | 09:05–11:30 | 9:05 a.m. – 2:30 p.m. | 3 jan 2024, 09:05–11:30',
  ru:'3–15 янв. 2024 г. | 3 янв. – 13 мар. 2024 г. | 3 янв. 2024 г. – 20 нояб. 2025 г. | 3–15 января | 03.01.2024–13.03.2024 | 09:05–11:30 | 9:05 AM – 2:30 PM | 3 янв. 2024 г., 09:05–11:30',
  pl:'3–15 sty 2024 | 3 sty–13 mar 2024 | 3 sty 2024–20 lis 2025 | 3–15 stycznia | 03.01–13.03.2024 | 09:05–11:30 | 9:05 AM–2:30 PM | 3 sty 2024, 09:05–11:30',
  tr:'3–15 Oca 2024 | 3 Oca – 13 Mar 2024 | 3 Oca 2024 – 20 Kas 2025 | 3 – 15 Ocak | 03.01.2024 – 13.03.2024 | 09:05–11:30 | ÖÖ 9:05 – ÖS 2:30 | 3 Oca 2024 09:05–11:30',
  fi:'3.–15.1.2024 | 3.1.–13.3.2024 | 3.1.2024–20.11.2025 | 3.–15. tammikuuta | 3.1.–13.3.2024 | 9.05–11.30 | 9.05 ap. – 2.30 ip. | 3.1.2024 9.05–11.30',
  da:'3.–15. jan. 2024 | 3. jan.–13. mar. 2024 | 3. jan. 2024–20. nov. 2025 | 3.–15. januar | 03.01.2024–13.03.2024 | 09.05–11.30 | 9.05 AM–2.30 PM | 3. jan. 2024 09.05–11.30',
  hi:'3–15 जन॰ 2024 | 3 जन॰ – 13 मार्च 2024 | 3 जन॰ 2024 – 20 नव॰ 2025 | 3 – 15 जनवरी | 3/1/24 – 13/3/24 | 9:05–11:30 am | 9:05 am – 2:30 pm | 3 जन॰ 2024, 9:05–11:30 am',
};
// Which side each part is of: 1, 2 or both (0).
const PARTS = {
  day:'0month:Jan 0literal:  1day:3 0literal: –  2day:15 0literal:,  0year:2024',
  month:'1day:3 1literal:  1month:Jan 0literal: –  2day:13 2literal:  2month:Mar 0literal:  0year:2024',
  time:'0day:3 0literal:  0month:Jan 0literal:  0year:2024 0literal:,  1hour:09 1literal:: 1minute:05 0literal:– 2hour:11 2literal:: 2minute:30',
  // A time of another day comes with its date, and a day of another year with its year.
  days:'1year:2024 1literal:/ 1month:1 1literal:/ 1day:3 1literal:  1hour:9 0literal:時～ 2year:2024 2literal:/ 2month:1 2literal:/ 2day:15 2literal:  2hour:9 0literal:時',
  years:'3 Jan 2024 – 20 Nov 2025',
  // Nothing that is shown differs, or nothing at all.
  hidden:'Jan 2024', same:'0month:Jan 0literal:  0year:2024',
  calendar:'2024-01-03 – 2024-01-15',
};

// Ranges of numbers keep the narrow spaces within a number.
const NUMBERS = ['12\u202f345–67\u202f890', '1integer:12 1group:\u202f 1integer:345 0literal:– 2integer:67 2group:\u202f 2integer:890'];

// Runs in a page, so it uses nothing from here.
const write = locales => {
  const at = (...a) => Date.UTC(...a), from = at(2024, 0, 3, 9, 5, 7);
  const ends = { day:at(2024, 0, 15, 9, 5, 7), month:at(2024, 2, 13, 11, 30, 7), year:at(2025, 10, 20, 11, 30, 7), hour:at(2024, 0, 3, 11, 30, 7), noon:at(2024, 0, 3, 14, 30, 7) };
  const date = { year:'numeric', month:'short', day:'numeric' }, time = { hour:'2-digit', minute:'2-digit' };
  const format = (locale, o) => new Intl.DateTimeFormat(locale, { timeZone:'UTC', ...o });
  const parts = (locale, o, end) => format(locale, o).formatRangeToParts(from, end).map(p => ({ shared:0, startRange:1, endRange:2 })[p.source] + p.type + ':' + p.value).join(' ');
  return {
    ranges:Object.fromEntries(locales.map(l => [l, [[date, ends.day], [date, ends.month], [date, ends.year], [{ month:'long', day:'numeric' }, ends.day], [{ dateStyle:'short' }, ends.month],
      [time, ends.hour], [{ ...time, hour12:true }, ends.noon], [{ ...date, ...time }, ends.hour]].map(([o, end]) => format(l, o).formatRange(from, end)).join(' | ')])),
    parts:{
      day:parts('en', date, ends.day), month:parts('en-GB', date, ends.month), time:parts('en-GB', { ...date, ...time }, ends.hour),
      days:parts('ja', { hour:'numeric' }, ends.day), years:format('en-GB', { month:'short', day:'numeric' }).formatRange(from, ends.year),
      hidden:format('en', { year:'numeric', month:'short' }).formatRange(from, ends.day), same:parts('en', { year:'numeric', month:'short' }, from),
      calendar:format('en-u-ca-iso8601', {}).formatRange(from, ends.day),
    },
  };
};

const host = reference ? null : spawn(native || process.execPath, native ? ['--engine', resolve(dirname(native), 'ks-engine'), '--assets', resolve(dirname(native), 'assets'), '--port', '0']
  : ['host/ks-serve.mjs', '--port', '0'], { stdio:['ignore', 'pipe', 'inherit'] });
let browser;
try {
  browser = reference ? await chromium.launch({ executablePath:process.env.CHROMIUM }) : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await (browser.contexts()[0] ?? await browser.newContext()).newPage();
  const seen = await page.evaluate(write, Object.keys(RANGES));
  assert.deepEqual(await page.evaluate(() => {
    const f = new Intl.NumberFormat('fr');
    return [f.formatRange(12345, 67890), f.formatRangeToParts(12345, 67890).map(p => ({ shared:0, startRange:1, endRange:2 })[p.source] + p.type + ':' + p.value).join(' ')];
  }), NUMBERS, 'ranges of numbers');
  const plain = value => JSON.parse(JSON.stringify(value).replace(/[\u2009\u202f]/g, ' '));
  assert.deepEqual(seen, native || reference ? { ranges:RANGES, parts:PARTS } : plain(write(Object.keys(RANGES))));
  console.log(`Ranges of dates and times are as they are in ${Object.keys(RANGES).length} languages`);
} finally {
  await browser?.close();
  host?.kill();
}
