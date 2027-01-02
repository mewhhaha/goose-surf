// Writes src/ks_intl_ranges.goose: how each language writes a range of dates or times.
// CHROMIUM=/path/to/chrome-headless-shell node tools/gen-date-ranges.mjs [--check]
// --check writes nothing, and fails if the file has other patterns than that browser.
//
// The patterns come from the CLDR data of that browser, read back from what
// Intl.DateTimeFormat makes of one pair of dates for each field that can differ.
//   |en:yMMMd.d=MMM {d} – {d}, y|   two dates that differ in the day first
//   |en:-= – |                      between two whole dates
//   |en:,=, |                       between a date and a range of times
//   |ja:yMMMd.t=y/M/d|              the date there, if it isn't as it is alone
// The braces hold what is of the first date and of the second. Before the dot is
// what the pattern for one date shows. A pair without a row is written as two
// whole dates.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {constants, zstdCompressSync, zstdDecompressSync} from 'node:zlib';

// The languages that src/ks_intl_data.goose has date patterns for.
const LOCALES = 'en en-GB en-CA en-IN fr de es it pt pt-PT sv ja zh zh-TW ko ar he nl ru pl tr fi da hi'.split(' ');

function collect(locales) {
  const n = 'numeric', t = '2-digit', s = 'short', l = 'long';
  const requests = [];
  for (const era of [{}, {era:s}]) for (const year of [{}, {year:n}]) for (const month of [{}, {month:n}, {month:t}, {month:s}, {month:l}])
    for (const weekday of [{}, {weekday:s}, {weekday:l}]) for (const day of [{}, {day:n}, {day:t}]) {
      if (era.era && !year.year || year.year && !month.month && (weekday.weekday || day.day)) continue;
      if (weekday.weekday && month.month && !day.day) continue;
      const o = {...era, ...year, ...month, ...weekday, ...day};
      if (Object.keys(o).length) requests.push(o);
    }
  for (const hour12 of [true, false]) for (const smaller of [{}, {minute:t}, {minute:t, second:t}, {minute:t, second:t, fractionalSecondDigits:3}]) for (const zone of [{}, {timeZoneName:s}])
    for (const hour of [n, t]) requests.push({hour, hour12, ...smaller, ...zone});
  requests.push({minute:t, second:t});

  // No value has two digits or is of two fields, so each tells its width.
  const at = (...a) => Date.UTC(...a), from = at(2003, 3, 5, 6, 7, 8);
  const ends = {y:at(2004, 5, 7, 9, 1, 2), M:at(2003, 5, 7, 9, 1, 2), d:at(2003, 3, 9, 4, 1, 2), a:at(2003, 3, 5, 15, 1, 2), h:at(2003, 3, 5, 9, 1, 2), m:at(2003, 3, 5, 6, 9, 2), s:at(2003, 3, 5, 6, 7, 9)};
  const quote = text => text.replace(/[A-Za-z']+/g, t => "'" + t.replace(/'/g, "''") + "'");
  const rows = new Map();
  for (const locale of locales) {
    const format = o => new Intl.DateTimeFormat(locale, {timeZone:'UTC', numberingSystem:'latn', ...o});
    const named = {};
    const learn = (pattern, type, o) => {
      for (const time of Object.values(ends)) (named[pattern] ??= new Set()).add(format(o).formatToParts(time).find(p => p.type === type).value);
    };
    learn('MMM', 'month', {month:s, day:n}); learn('LLL', 'month', {month:s});
    learn('MMMM', 'month', {month:l, day:n}); learn('LLLL', 'month', {month:l});
    learn('EEE', 'weekday', {weekday:s, month:s, day:n}); learn('EEEE', 'weekday', {weekday:l, month:l, day:n});
    const name = (value, long, ...patterns) => {
      if (long) patterns.reverse();
      return patterns.find(p => named[p].has(value));
    };
    const letters = ({type, value}, o) => {
      switch (type) {
        case 'era': return 'G';
        case 'year': return 'y';
        case 'month': return /^\d+$/.test(value) ? 'M'.repeat(value.length) : name(value, o.month === l, 'MMM', 'MMMM') ?? name(value, o.month === l, 'LLL', 'LLLL');
        case 'weekday': return name(value, o.weekday === l, 'EEE', 'EEEE') ?? (o.weekday === l ? 'EEEE' : 'EEE');
        case 'day': return 'd'.repeat(value.length);
        case 'dayPeriod': return 'a';
        case 'hour': return (o.hour12 ? 'h' : 'H').repeat(value.length);
        case 'minute': return 'm'.repeat(value.length);
        case 'second': return 's'.repeat(value.length);
        case 'fractionalSecond': return 'SSS';
        case 'timeZoneName': return 'z';
      }
    };
    const write = (parts, o) => {
      let text = '', source = 'shared', literal = '';
      for (const part of parts) {
        if ((part.source ?? 'shared') !== source) {
          text += quote(literal) + (source === 'shared' ? '' : '}') + (part.source === 'shared' ? '' : '{');
          literal = '';
          source = part.source;
        }
        if (part.type === 'literal') { literal += part.value; continue; }
        text += quote(literal) + letters(part, o);
        literal = '';
      }
      return text + quote(literal) + (source === 'shared' ? '' : '}');
    };
    const key = pattern => {
      const runs = {};
      for (const [run] of pattern.replace(/'[^']*'/g, '').matchAll(/([A-Za-z])\1*/g)) runs[run[0] === 'L' ? 'M' : run[0]] = run.length;
      return [...'GyMEdhHmsSz'].map(c => !runs[c] ? '' : c === 'M' && runs[c] >= 3 ? 'M'.repeat(runs[c]) : c === 'E' && runs[c] === 4 ? 'EEEE' : c).join('');
    };
    const between = format({weekday:s}).formatRangeToParts(from, ends.d).find(p => p.type === 'literal').value;
    rows.set(locale + ':-', between);
    const timed = o => {
      const parts = format({...o, hour:n, minute:n}).formatRangeToParts(from, ends.h);
      return write(parts.slice(0, parts.findIndex(p => p.type === 'hour' || p.type === 'dayPeriod')), o);
    };
    const numeric = {year:n, month:n, day:n};
    const glue = timed(numeric).slice(write(format(numeric).formatToParts(from), numeric).length);
    rows.set(locale + ':,', glue);
    const plain = new Map();
    for (const o of requests) {
      const f = format(o), one = write(f.formatToParts(from), o);
      if (o.day && !o.hour) {
        const date = timed(o), id = `${locale}:${key(one)}.t`;
        if (date !== one + glue && date.endsWith(glue) && !rows.has(id)) rows.set(id, date.slice(0, date.length - glue.length));
      }
      const [, before, fields, after] = /^((?:[^A-Za-z']|'[^']*')*)(.*?)((?:[^A-Za-z']|'[^']*')*)$/.exec(one);
      const whole = `${before}{${fields}}${after}${quote(between)}${before}{${fields}}${after}`;
      for (const field in ends) {
        if ((o.hour || o.minute) && /[yM]/.test(field)) continue; // as for days
        const text = write(f.formatRangeToParts(from, ends[field]), o);
        if (!text.includes('{')) continue;
        const id = `${locale}:${key(one)}.${field}`;
        if (text !== whole) { if (!rows.has(id)) rows.set(id, plain.get(id) ?? text); }
        else if (!plain.has(id)) plain.set(id, text);
      }
    }
  }
  return [...rows];
}

assert(process.env.CHROMIUM, 'Set CHROMIUM to the chrome-headless-shell executable.');
const dir = mkdtempSync(join(tmpdir(), 'gen-date-ranges-'));
let rows;
try {
  const page = join(dir, 'page.html');
  writeFileSync(page, `<!doctype html><meta charset=utf-8><pre></pre><script>
    document.querySelector('pre').textContent = encodeURIComponent(JSON.stringify((${collect})(${JSON.stringify(LOCALES)})));</script>`);
  const html = execFileSync(process.env.CHROMIUM, ['--headless', '--no-first-run', '--user-data-dir=' + join(dir, 'profile'), '--dump-dom', pathToFileURL(page).href],
    {encoding:'utf8', maxBuffer:1e8, stdio:['ignore', 'pipe', 'ignore']});
  rows = JSON.parse(decodeURIComponent(/<pre>([^<]+)<\/pre>/.exec(html)[1]));
} finally { rmSync(dir, {recursive:true, force:true}); }
const table = Buffer.from(rows.map(([key, value]) => {
  assert(!/[|=]|undefined/.test(value), `${key} ${value}`);
  return `|${key}=${value}`;
}).join('') + '|');
const version = execFileSync(process.env.CHROMIUM, ['--version'], {encoding:'utf8'}).trim();
const file = fileURLToPath(new URL('../src/ks_intl_ranges.goose', import.meta.url));
if (process.argv.includes('--check')) {
  // The packed bytes also depend on the version of zstd, so what is in them counts.
  const text = /return "((?:[^"\\]|\\.)*)"/.exec(readFileSync(file, 'utf8'))[1];
  const bytes = Buffer.from(text.replace(/\\x([0-9a-f]{2})|\\(.)/g, (_, hex, c) => hex ? String.fromCharCode(parseInt(hex, 16)) : c), 'latin1');
  const split = data => data.toString().split('|'), had = split(zstdDecompressSync(bytes)), want = split(table);
  const other = [...want.filter(x => !had.includes(x)).map(x => '+ ' + x), ...had.filter(x => !want.includes(x)).map(x => '- ' + x)];
  assert.deepEqual(other, [], `${version} has other patterns`);
  assert.deepEqual(had, want, 'the rows are in another order');
  console.log(`src/ks_intl_ranges.goose has the ${rows.length} rows of ${version}`);
  process.exit();
}
const packed = zstdCompressSync(table, {params:{[constants.ZSTD_c_compressionLevel]:19}});
const literal = Array.from(packed, c => c === 34 || c === 92 ? '\\' + String.fromCharCode(c) :
  c < 32 || c > 126 ? '\\x' + c.toString(16).padStart(2, '0') : String.fromCharCode(c)).join('');
writeFileSync(file, `// Generated by tools/gen-date-ranges.mjs; don't edit. CLDR data, as ${version} has it. See host/UNICODE-LICENSE.
namespace ks_intl;

import ks_intl_data;

var cache_ranges: u8[>..] = [];
fn raw_ranges() -> const u8[:] { return "${literal}"; }
fn range_patterns() -> const u8[:] { load_zstd(raw_ranges(), cache_ranges, ${table.length}); return cache_ranges[..]; }
`);
console.log(`${rows.length} rows, ${table.length} bytes, ${packed.length} packed`);
