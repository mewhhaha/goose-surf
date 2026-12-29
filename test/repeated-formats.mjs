// Prices, dates and comparisons for a language are asked of the host a few times, and then put
// together in the page. They must read the same as when the host is asked for each one.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;

// Sits on the socket between host and engine, and notes each question of a page about a language.
const folder = await mkdtemp(join(tmpdir(), 'ks-formats-')), notes = join(folder, 'notes'), engine = join(folder, 'engine');
await writeFile(notes, '');
await writeFile(engine, `#!${process.execPath}
const net = require('net'), [from, path, assets] = process.argv.slice(2), question = '{' + ['what', 'intl'].map(s => '\\\\"' + s + '\\\\"').join(':');
const child = require('child_process').spawn(${JSON.stringify(resolve(process.env.KS_ENGINE ?? 'out/ks-engine'))}, [from, path + '2', assets], {stdio: ['inherit', 'pipe', 'inherit']});
child.stdout.once('data', ready => net.createServer(host => {
  const page = net.connect(path + '2');
  let rest = '';
  page.on('data', data => {
    const lines = (rest + data.toString('latin1')).split('\\n');
    rest = lines.pop();
    for (const line of lines) if (line.includes(question)) require('fs').appendFileSync(${JSON.stringify(notes)}, '.');
  });
  host.pipe(page).pipe(host);
  for (const s of [host, page]) s.on('error', () => {}).on('close', () => { host.destroy(); page.destroy(); });
}).listen(path, () => process.stdout.write(ready)));
child.on('exit', code => process.exit(code ?? 1));
process.on('SIGTERM', () => child.kill());
`, {mode: 0o755});
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0', '--engine', engine,
  '--assets', resolve(process.env.KS_ASSETS ?? 'out/assets')], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// The host rounds halves up itself for halfCeil and halfFloor, so these always ask it.
function numbers() {
  const values = [0, -0, 1, -1, 7, 12, 999.5, -999.5, 1005, 1234.5, 9999.995, 12345.675, -1234567.891, 1.005, 0.995, -0.004, 0.0049999, 1e-7,
    5e-324, 123456789012, 999999999999999900000, 1e21, -1e21, NaN, Infinity, -Infinity, 12345678901234567890n, -5n, '0x10', '12.345'];
  for (let i = 0; i < 40; i++) values.push(Math.sin(i + 1) * 10 ** (i % 12), +(i * 37.129).toFixed(i % 4));
  const formats = [['en-US', {style: 'currency', currency: 'USD'}], ['de-DE', {style: 'currency', currency: 'EUR'}], ['ja-JP', {style: 'currency', currency: 'JPY'}],
    ['en-US', {style: 'currency', currency: 'KWD', currencyDisplay: 'code'}], ['es-ES', {}], ['en-IN', {style: 'currency', currency: 'INR'}], ['hi', {}],
    ['ar-EG', {style: 'currency', currency: 'EGP'}], ['he', {style: 'currency', currency: 'ILS'}], ['fa', {style: 'percent', maximumFractionDigits: 1}],
    ['en-US', {style: 'currency', currency: 'USD', currencySign: 'accounting', signDisplay: 'exceptZero'}], ['en', {style: 'currency', currency: 'USD', currencyDisplay: 'name'}],
    ['fr', {minimumIntegerDigits: 6, maximumFractionDigits: 0}], ['pl', {useGrouping: 'always'}], ['en', {useGrouping: false, minimumFractionDigits: 4}],
    ['en-u-nu-hanidec', {}], ['en', {numberingSystem: 'mathsanb'}], ['en', {notation: 'compact'}], ['sv', {style: 'percent', signDisplay: 'always'}]];
  const wrong = [];
  for (const [locale, options] of formats) {
    const up = new Intl.NumberFormat(locale, {...options, roundingMode: 'halfCeil'}), down = new Intl.NumberFormat(locale, {...options, roundingMode: 'halfFloor'});
    const f = new Intl.NumberFormat(locale, options), before = JSON.stringify(f.resolvedOptions());
    for (let round = 0; round < 2; round++) for (const v of values) {
      const exact = v < 0 ? down : up, seen = [f.format(v), JSON.stringify(f.formatToParts(v))];
      if (typeof v !== 'string') seen.push(v.toLocaleString(locale, options));
      const right = [exact.format(v), JSON.stringify(exact.formatToParts(v)), exact.format(v)];
      seen.forEach((text, i) => { if (text !== right[i]) wrong.push([locale, options, String(v), text, right[i]]); });
      // What a page does with the parts must not reach later ones.
      f.formatToParts(v).forEach(p => { p.value = 'x'; });
    }
    if (values.map(f.format).join() !== values.map(v => f.format(v)).join()) wrong.push([locale, options, 'map']);
    if (JSON.stringify(f.resolvedOptions()) !== before) wrong.push([locale, options, 'resolvedOptions']);
  }
  return wrong;
}

// The host is always asked about a Temporal.Instant.
function dates() {
  const times = [0, -1, 1, 951782400000, 1709164800000, 1741503599999, 1741503600000, 1762063199000, 1762063200000, 1743296399999, 1743296400000,
    -62135596800000, -62135596800001, -62167219200001, 8.64e15, -8.64e15, 4133980799999, 4133980800000, 43200000, 43200001, 43201000, 43260000, 46800000];
  for (let i = 0; i < 60; i++) times.push(Math.floor(Math.sin(i + 1) * 4e12), 17e11 + i * 864e5);
  const day = {year: 'numeric', month: 'numeric', day: 'numeric'}, clock = {hour: 'numeric', minute: '2-digit', second: '2-digit'};
  const formats = [['en-US', day], ['en-US', {...day, ...clock}], ['de-DE', {...day, ...clock, timeZone: 'Europe/Berlin'}], ['en-GB', {...day, month: 'long', weekday: 'long'}],
    ['en-US', {...day, ...clock, timeZone: 'America/New_York', timeZoneName: 'short'}], ['ja', {...day, era: 'short', month: 'long'}], ['ar-EG', {...day, ...clock}],
    ['zh-TW', clock], ['en', {hour: 'numeric', dayPeriod: 'short'}], ['en-US', {...clock, fractionalSecondDigits: 3}], ['th', day], ['en', {...day, calendar: 'iso8601'}],
    ['fr', {...day, ...clock, timeZone: '-03:30', timeZoneName: 'longOffset'}], ['en', {...day, ...clock, hourCycle: 'h24', timeZone: 'Australia/Lord_Howe'}],
    ['en', {year: '2-digit', month: 'narrow'}], ['en-US', {...clock, timeZone: 'Africa/Casablanca', timeZoneName: 'long'}], ['en-u-nu-hanidec', day]];
  const wrong = [];
  for (const [locale, options] of formats) {
    const f = new Intl.DateTimeFormat(locale, options);
    for (let round = 0; round < 2; round++) for (const t of times) {
      const instant = Temporal.Instant.fromEpochMilliseconds(t), right = [f.format(instant), JSON.stringify(f.formatToParts(instant))];
      const seen = [f.format(t), JSON.stringify(f.formatToParts(t))];
      if (options.year && options.hour) { seen.push(new Date(t).toLocaleString(locale, options)); right.push(right[0]); }
      seen.forEach((text, i) => { if (text !== right[i]) wrong.push([locale, options, t, text, right[i]]); });
      f.formatToParts(t).forEach(p => { p.value = 'x'; });
    }
  }
  return wrong;
}

// An array sorted with a collator's own function is sorted by the host at once.
function orders() {
  const words = ['Öster', 'ada', 'Ada', 'àda', 'Zeus', 'Ånd', 'aend', 'ärger', 'arger', 'Straße', 'Strasse', 'e\u0301', 'é', 'e', 'z\u0327a', 'Олег', 'Ёлка', 'елка', 'きん', '李', '𐐒',
    'file 10', 'file 9', 'file 009', 'file-9', 'file', '', ' ', '10', '٢', '2', 'a b', 'a-b', 'ab', 'İ', 'i', 'ı', 'I', 'œuf', 'oeuf', '\u00ada', '1½', '①', 'ch', 'cz', '\ud800', 'x\0y'];
  const wrong = [];
  for (const [locale, options] of [['en'], ['de-u-co-phonebk', {numeric: true}], ['sv'], ['tr'], ['da'], ['th'], ['en', {sensitivity: 'base'}], ['en', {sensitivity: 'accent', numeric: true}],
    ['de', {sensitivity: 'case'}], ['en', {caseFirst: 'upper'}], ['fr', {ignorePunctuation: true, usage: 'search'}]]) {
    const right = words.slice().sort(new Intl.Collator(locale, options).compare);
    const seen = words.slice().sort((a, b) => a.localeCompare(b, locale, options));
    if (JSON.stringify(seen) !== JSON.stringify(right)) wrong.push([locale, options, seen, right]);
  }
  return wrong;
}

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  const questions = async run => {
    const before = (await readFile(notes, 'utf8')).length;
    await page.evaluate(run);
    return (await readFile(notes, 'utf8')).length - before;
  };
  const prices = await questions(() => { for (let i = 0; i < 2000; i++) (i * 7.31).toLocaleString('en-US', {style: 'currency', currency: 'USD'}); });
  assert(prices > 0, 'the questions of the page are counted');
  assert(prices < 50, `${prices} questions for 2,000 prices`);
  // V8 can't split this format into parts, and must not be asked to.
  assert.equal(await page.evaluate(() => new Set([0, 4e9, 8e9, 12e9].map(t => new Date(t).toLocaleDateString('gd', {year: 'numeric', month: 'short'}))).size), 4);
  const days = await questions(() => { for (let i = 0; i < 2000; i++) new Date(16e11 + i * 864e5).toLocaleDateString('en-US'); });
  if (native) assert(days < 100, `${days} questions for 2,000 dates`);
  if (native) {
    const zoned = await questions(() => { for (let i = 0; i < 2000; i++) new Date(16e11 + i * 864e5).toLocaleDateString('de', {timeZone: 'Europe/Paris'}); });
    assert(zoned < 120, `${zoned} questions for 2,000 dates in a time zone`);
    const names = await questions(() => { Array.from({length: 400}, (_, i) => 'é' + i * 7919 % 1000).sort((a, b) => a.localeCompare(b)); });
    assert(names < 50, `${names} questions for sorting 400 names`);
  }
  for (const check of [numbers, dates, orders]) assert.deepEqual(await page.evaluate(check), [], check.name);
  await browser.close();
  console.log('ok repeated formats', {prices, days});
} finally {
  host.kill();
  await exited;
  await rm(folder, {recursive: true, force: true});
}
