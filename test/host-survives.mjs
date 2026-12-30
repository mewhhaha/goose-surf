// What a page's process writes, and a page asks for, must not end the host with
// all its tabs. A program in between adds bad lines to what the engine writes.
// KS_HOST names a native host; without it the Node host runs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST, out = native ? dirname(resolve(native)) : fileURLToPath(new URL('../out', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ks-between-')), between = join(dir, 'engine');
// After a line with add:NAME: come the bad lines of that name.
writeFileSync(between, `#!${process.execPath}
const {spawn} = require('node:child_process'), net = require('node:net');
const [,, flag, path, assets] = process.argv, own = path + '-own';
const bad = {
  json: '{oops\\n', null: 'null\\n', event: '{"event":5}\\n', post: '{"post":"fetch"}\\n', port: '{"post":"port","data":{"out":"x"}}\\n', shape: '{"post":"sharedWorker","data":{}}\\n',
  heavy: () => '[' + '[],'.repeat(28e6) + '1]\\n', endless: () => Buffer.alloc(6e8, 97),
  behind: () => '#B 1 {"post":"broadcast","data":{"name":"x","more":[' + '[],'.repeat(28e6) + '1]}}\\na', long: '#B 134217700 {"post":"broadcast","data":{"name":"x"}}\\n',
  unread: () => '#B 3 {"post":"port","data":{"to":' + to + ',"plain":true}}\\nc\\x01\\x02',
  // Fields that hold text, as an object with a length: 1 GB if someone makes room for it.
  sized: '{"post":"fetch","data":{"id":900001,"kind":"fetch","url":"http://127.0.0.1:1/","method":"POST","headers":[],"body":{"length":1e9}}}\\n' +
    '{"post":"ask","data":{"id":900002,"what":"compress","format":"gzip","bytes":{"length":1e9}}}\\n{"post":"ask","data":{"id":900003,"what":"decompress","format":"gzip","bytes":{"length":1e9}}}\\n',
};
// Records of messages that our engine doesn't write.
const records = {
  code: [['r', 0], [['O', [['toString', ['r', 1]]]], ['T', 'Function', 'x', 'globalThis.taken = true; return "taken"', null]]],
  object: [['r', 0], [['T', 'Object', 'x', 0, null]]],
  room: [['r', 0], [['T', 'ArrayBuffer', 3e9, 0, null]]],
  view: [['r', 0], [['T', 'Uint8Array', 3e9, 0, null]]],
  bitmap: [['r', 0], [['B', 5, 4294967296, '']]],
  small: [['r', 0], [['B', 1000, 1000, 'AAAA']]],
  right: [['r', 0], [['T', 'Uint8Array', ['r', 1], 1, 2], ['Y', 'AQIDBA==', -1]]],
};
for (const [name, [root, list]] of Object.entries(records)) bad[name] = () => JSON.stringify({post: 'port', data: {to: JSON.parse(to), data: JSON.stringify([root, list, []])}}) + '\\n';
let to; // the port that last got a message
const engine = spawn(${JSON.stringify(join(out, 'ks-engine'))}, [flag, own, assets], {stdio: ['pipe', 'pipe', 'inherit']});
process.stdin.on('end', () => { engine.kill('SIGKILL'); process.exit(); }).resume();
engine.stdout.pipe(process.stdout);
net.createServer(host => {
  const page = net.connect(own);
  let tail = '';
  page.setEncoding('latin1').on('data', text => {
    const lines = (tail + text).split('\\n');
    tail = lines.pop();
    for (const line of lines) {
      host.write(line + '\\n', 'latin1');
      to = /"post":"port","data":\\{"to":("[^"]*"|\\d+)/.exec(line)?.[1] ?? to;
      const more = bad[/add:(\\w+):/.exec(line)?.[1]];
      if (more) host.write(typeof more === 'string' ? more : more(), 'latin1');
    }
  });
  host.on('data', data => page.write(data));
  for (const [a, b] of [[host, page], [page, host]]) a.on('error', () => b.destroy()).on('close', () => b.destroy());
}).listen(path);
`, {mode: 0o755});

let host, browser, passed = 0, failed = 0;
const check = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) passed++;
  else { failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
};
const start = async () => {
  const options = ['--port', '0', '--engine', between, '--assets', join(out, 'assets')];
  host = spawn(native || process.execPath, native ? options : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url)), ...options], {stdio: ['ignore', 'pipe', 'ignore']});
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
};
// What the page says, or that it is gone, and whether another tab is still there.
const run = async (name, look, want, arg) => {
  if (!host || host.exitCode !== null || host.signalCode !== null) await start();
  const other = await browser.newPage(), page = await browser.newPage();
  await other.evaluate(() => { window.kept = 'kept'; });
  let timer;
  const soon = p => Promise.race([p.catch(e => /crashed|closed/.test(e.message) ? 'gone' : e.message.split('\n')[0]), new Promise(r => { timer = setTimeout(r, 25000, 'took too long'); })]).finally(() => clearTimeout(timer));
  const got = await soon(page.evaluate(look, arg));
  check(name, [got, await soon(other.evaluate(() => window.kept))], [want, 'kept']);
  for (const p of [other, page]) await soon(p.close());
};

try {
  const say = async name => { console.log(`add:${name}:`); await new Promise(r => setTimeout(r, 50)); return 'here'; };
  for (const name of ['json', 'null', 'event', 'post', 'port', 'shape']) await run(`a bad line: ${name}`, say, 'here', name);
  await run('a line that becomes too many objects', say, 'gone', 'heavy');
  await run('a line without an end', say, 'gone', 'endless');
  await run('a line with bytes that becomes too many objects', say, 'gone', 'behind');
  await run('a line with more bytes than a page may send', say, 'gone', 'long');
  await run('bytes that nobody can read, for a port that moves on', async () => {
    const worker = new Worker(URL.createObjectURL(new Blob(['let port; onmessage = ({ports}) => { if (ports[0]) { port = ports[0]; postMessage("has it"); } else try { postMessage("back", [port]); } catch (e) { postMessage(String(e)); } }'])));
    const said = () => new Promise(r => { worker.onmessage = r; }), {port1, port2} = new MessageChannel(), got = [];
    worker.postMessage('', [port2]); await said();
    port1.postMessage('before'); console.log('add:unread:'); await new Promise(r => setTimeout(r, 200)); port1.postMessage('after');
    await new Promise(r => setTimeout(r, 200)); worker.postMessage('');
    const {data, ports: [port]} = await said();
    if (!port) return data;
    port.onmessageerror = () => got.push('error'); port.onmessage = e => got.push(e.data);
    await new Promise(r => setTimeout(r, 200));
    return got.join();
  }, 'before,error,after');

  await run('text with a made-up length', say, 'here', 'sized');
  // A worker is another process. It may only get data from a page that was taken over.
  const receive = async name => {
    const worker = new Worker(URL.createObjectURL(new Blob([`onmessage = ({ports: [port]}) => {
      port.onmessageerror = () => postMessage('error');
      port.onmessage = ({data}) => { let text; try { text = String(data); } catch (e) { text = e.name; } postMessage(data === 'start' ? 'start' : (globalThis.taken ? 'code ran: ' : 'data: ') + text); };
      postMessage('ready');
    }`])));
    const said = () => new Promise(r => { worker.onmessage = e => r(e.data); worker.onerror = () => r('worker failed'); }), {port1, port2} = new MessageChannel();
    let next = said(); worker.postMessage('', [port2]); await next;
    next = said(); port1.postMessage('start'); await next;
    next = said(); console.log(`add:${name}:`);
    return Promise.race([next, new Promise(r => setTimeout(r, 8000, 'no answer'))]);
  };
  for (const name of ['code', 'object', 'room', 'view', 'bitmap', 'small']) await run(`a hostile record: ${name}`, receive, 'error', name);
  await run('a record of a view', receive, 'data: 2,3', 'right');

  // V8 can't split these dates into parts.
  await run('dates with the year of the week', () => [
    ['gd', {year: 'numeric', month: 'short'}], ['ksh', {year: 'numeric', month: '2-digit'}], ['sc', {year: '2-digit', month: 'numeric', weekday: 'long'}],
    ['de-CH', {year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'long', era: 'short'}],
    ['gl', {calendar: 'japanese', dateStyle: 'full'}], ['te', {calendar: 'buddhist', year: 'numeric', month: 'long'}],
  ].map(([language, options]) => {
    const f = new Intl.DateTimeFormat(language, {...options, timeZone: 'UTC'}), types = parts => parts.map(p => p.type).filter(t => /year|month/.test(t)).sort().join();
    return types(f.formatToParts(Date.UTC(2021, 0, 1))) + ' ' + (types(f.formatRangeToParts(0, 4e10)).includes('month,') ? 'range' : '');
  }), Array(6).fill('month,year range'));
  // The host answers all of these itself, so an abort ends this test.
  if (!native) {
    const {intl} = await import('../host/intl.mjs'), letters = [...'abcdefghijklmnopqrstuvwxyz'];
    const languages = Intl.DateTimeFormat.supportedLocalesOf([...letters.flatMap(a => letters.flatMap(b => [a + b, ...letters.map(c => a + b + c)])), 'de-CH']);
    const formats = [{dateStyle: 'full'}, {dateStyle: 'short'}];
    for (const year of ['numeric', '2-digit']) for (const month of ['numeric', 'short', 'long']) for (const day of [undefined, 'numeric']) for (const weekday of [undefined, 'long']) for (const era of [undefined, 'short']) formats.push({year, month, day, weekday, era});
    let missing = 0;
    for (const language of languages) for (const format of formats) for (const calendar of [undefined, 'japanese'])
      if (!intl({cls: 'DateTimeFormat', method: 'formatToParts', locales: [language], options: {...format, calendar}, args: [0]}).value?.some(p => /year/i.test(p.type))) missing++;
    check('dates in all languages have a year', missing, 0);
  }

  // A new host, as the lines above took much memory.
  if (host.exitCode === null && host.signalCode === null) { host.kill('SIGKILL'); await once(host, 'exit'); }
  // The words of a long text go to the host in pieces.
  await run('long texts have the segments of short ones', () => {
    const part = "It's 3.14 o'clock. 你好世界 ภาษาไทย e\u0301 \u{1f1f8}\u{1f1ea}\r\n", times = Math.ceil(1100000 / part.length);
    return ['word', 'grapheme', 'sentence'].map(granularity => {
      const s = new Intl.Segmenter('en', {granularity}), want = [...s.segment(part)], all = s.segment(part.repeat(times));
      let i = 0;
      for (const x of all) {
        const w = want[i % want.length];
        if (x.segment !== w.segment || x.index !== w.index + Math.floor(i / want.length) * part.length || x.isWordLike !== w.isWordLike) return 'differs at ' + x.index;
        i++;
      }
      return i === want.length * times;
    });
  }, [true, true, true]);
  // One segment is longer than a piece here.
  await run('a long word', () => [...new Intl.Segmenter('en', {granularity: 'word'}).segment('a'.repeat(2500000) + ' b')].map(s => s.segment.length), [2500000, 1, 1]);
  await run('a text of many segments', () => { const s = new Intl.Segmenter('en').segment('a'.repeat(4000000)); return s.containing(3999999).index; }, 3999999);
  const peak = +/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${host.pid}/status`, 'utf8'))[1] / 1024;
  check('the memory of the host stays below 1,000 MB', peak < 1000 || peak, true);
} catch (error) {
  failed++;
  console.error(error);
}
host?.kill('SIGKILL');
rmSync(dir, {recursive: true, force: true});
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
