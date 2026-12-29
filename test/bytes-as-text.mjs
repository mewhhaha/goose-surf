// The base64 and hex methods of Uint8Array: what is read and written, also when
// the text is wrong in the middle, and that a large array takes no time worth
// noting. KS_HOST names a native host; without it the Node host runs.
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

// Each row: the text, the options, the length of the target, and what comes out:
// all bytes, or the error; units read and bytes written; the target afterwards.
const url = {alphabet: 'base64url'}, strict = {lastChunkHandling: 'strict'}, stop = {lastChunkHandling: 'stop-before-partial'};
const reads = [
  ['', undefined, 4, '', '0/0', '9,9,9,9'],
  ['AQIDBA==', undefined, 4, '1,2,3,4', '8/4', '1,2,3,4'],
  [' A\tQ\nI\fD\rBA = = ', undefined, 5, '1,2,3,4', '16/4', '1,2,3,4,9'],
  ['AQ\vID', undefined, 4, 'SyntaxError', 'SyntaxError', '9,9,9,9'],
  ['AQ\u00a0ID', undefined, 4, 'SyntaxError', 'SyntaxError', '9,9,9,9'],
  ['AQIDBA', undefined, 4, '1,2,3,4', '6/4', '1,2,3,4'],
  ['AQIDBA', strict, 4, 'SyntaxError', 'SyntaxError', '1,2,3,9'],
  ['AQIDBA', stop, 4, '1,2,3', '4/3', '1,2,3,9'],
  ['AQIDBA=', stop, 4, '1,2,3', '4/3', '1,2,3,9'],
  ['AQIDBA=', undefined, 4, 'SyntaxError', 'SyntaxError', '1,2,3,9'],
  ['AQIDBB==', undefined, 4, '1,2,3,4', '8/4', '1,2,3,4'],
  ['AQIDBB==', strict, 4, 'SyntaxError', 'SyntaxError', '1,2,3,9'],
  ['AQIDBAV=', strict, 5, 'SyntaxError', 'SyntaxError', '1,2,3,9,9'],
  ['AQIDB', undefined, 4, 'SyntaxError', 'SyntaxError', '1,2,3,9'],
  ['AQIDBA==A', undefined, 5, 'SyntaxError', 'SyntaxError', '1,2,3,9,9'],
  ['AQIDBAUG!', undefined, 7, 'SyntaxError', 'SyntaxError', '1,2,3,4,5,6,9'],
  ['AQIDBAUG!', undefined, 6, 'SyntaxError', '8/6', '1,2,3,4,5,6'],
  ['AQIDBAUG', undefined, 5, '1,2,3,4,5,6', '4/3', '1,2,3,9,9'],
  ['AQIDBAUG', undefined, 0, '1,2,3,4,5,6', '0/0', ''],
  ['-_-_', url, 3, '251,255,191', '4/3', '251,255,191'],
  ['-_-_', undefined, 3, 'SyntaxError', 'SyntaxError', '9,9,9'],
  ['+/+/', undefined, 3, '251,255,191', '4/3', '251,255,191'],
  ['+/+/', url, 3, 'SyntaxError', 'SyntaxError', '9,9,9'],
  ['AQI\u0144', undefined, 3, 'SyntaxError', 'SyntaxError', '9,9,9'],
  ['0aFf10', 'hex', 4, '10,255,16', '6/3', '10,255,16,9'],
  ['0aFf10', 'hex', 2, '10,255,16', '4/2', '10,255'],
  ['0afg10', 'hex', 3, 'SyntaxError', 'SyntaxError', '10,9,9'],
  ['0af', 'hex', 3, 'SyntaxError', 'SyntaxError', '9,9,9'],
  ['0a\u0130f', 'hex', 3, 'SyntaxError', 'SyntaxError', '10,9,9'],
];
function readAll(rows) {
  const caught = f => { try { return f(); } catch (e) { return e.name; } };
  return rows.map(([text, options, size]) => {
    const to = new Uint8Array(size).fill(9), hex = options === 'hex';
    const bytes = caught(() => String(hex ? Uint8Array.fromHex(text) : Uint8Array.fromBase64(text, options)));
    const counts = caught(() => { const r = hex ? to.setFromHex(text) : to.setFromBase64(text, options); return r.read + '/' + r.written; });
    return [bytes, counts, String(to)];
  });
}

function behaviour() {
  const out = {}, caught = f => { try { return f(); } catch (e) { return e.name; } };
  const all = Uint8Array.from({length: 256}, (_, i) => i);
  out.lengths = [0, 1, 2, 3, 4, 255, 256].map(n => { const v = all.subarray(256 - n); return [v.toBase64(), v.toBase64({alphabet: 'base64url', omitPadding: true}), v.toHex()]; });
  // Options are read once each, in order, before the array is looked at.
  const log = [], options = v => new Proxy({}, {get(_, k) { log.push(k); if (v && k === v.at) v.do(); return undefined; }});
  all.toBase64(options());
  Uint8Array.fromBase64('AQID', options());
  const gone = new Uint8Array(4);
  out.detachedByOptions = [
    caught(() => gone.setFromBase64('AQID', options({at: 'lastChunkHandling', do: () => gone.buffer.transfer()}))),
    caught(() => gone.toBase64()), caught(() => gone.toHex()), caught(() => gone.setFromHex('00'))];
  out.log = log.join();
  // A view that follows its buffer, and memory that others see
  const buffer = new ArrayBuffer(3, {maxByteLength: 8}), follows = new Uint8Array(buffer, 1), fixed = new Uint8Array(buffer, 1, 2);
  buffer.resize(6);
  out.grown = [follows.setFromHex('0102030405060708').written, follows.toHex()];
  buffer.resize(2);
  out.shrunk = [follows.setFromBase64('AQID').written, follows.toHex(), follows.setFromHex('07').written, follows.toBase64(), caught(() => fixed.toHex()), caught(() => fixed.setFromHex('01'))];
  const shared = new Uint8Array(new SharedArrayBuffer(4), 1);
  out.shared = [shared.setFromBase64('AQID').written, new Uint8Array(shared.buffer).toHex()];
  out.wrong = [
    () => Uint8Array.fromBase64({toString: () => 'AQID'}), () => Uint8Array.fromHex(12), () => all.setFromBase64(1),
    () => Uint8Array.fromBase64('', null), () => Uint8Array.fromBase64('', {alphabet: Object('base64')}),
    () => Uint8Array.fromBase64('', {lastChunkHandling: 'Loose'}), () => all.toBase64({alphabet: 'hex'}),
    () => all.toBase64.call(new Uint8ClampedArray(2)), () => all.toHex.call([1]), () => all.setFromHex.call(new Int8Array(2), '00'),
  ].map(caught);
  const made = Uint8Array.fromBase64('AQIDBA==');
  out.made = [made.buffer.byteLength, made.byteOffset, Object.getPrototypeOf(made.buffer) === ArrayBuffer.prototype];
  return out;
}

function large() {
  const bytes = new Uint8Array(6e6 + 1).map((_, i) => i * 31 ^ i >> 8);
  const text = bytes.toBase64(), hex = bytes.toHex(), to = new Uint8Array(bytes.length);
  const same = l => {
    if (l.length !== bytes.length) return false;
    for (let i = 0; i < l.length; i++) if (l[i] !== bytes[i]) return false;
    return true;
  };
  return [text === btoa(new TextDecoder('x-user-defined').decode(bytes).replace(/[\uf780-\uf7ff]/g, c => String.fromCharCode(c.charCodeAt(0) & 255))),
    same(Uint8Array.fromBase64(text)), same(Uint8Array.fromHex(hex)), to.setFromBase64(text).read === text.length && same(to)];
}

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const rows = await page.evaluate(readAll, reads);
  reads.forEach(([text, options, size, ...expected], i) => assert.deepEqual(rows[i], expected, JSON.stringify([text, options, size])));
  const all = Buffer.from(Array.from({length: 256}, (_, i) => i));
  assert.deepEqual(await page.evaluate(behaviour), {
    lengths: [0, 1, 2, 3, 4, 255, 256].map(n => { const b = all.subarray(256 - n); return [b.toString('base64'), b.toString('base64url'), b.toString('hex')]; }),
    log: 'alphabet,omitPadding,alphabet,lastChunkHandling,alphabet,lastChunkHandling',
    detachedByOptions: Array(4).fill('TypeError'),
    grown: [5, '0102030405'], shrunk: [0, '01', 1, 'Bw==', 'TypeError', 'TypeError'],
    shared: [3, '00010203'], wrong: Array(10).fill('TypeError'), made: [4, 0, true],
  });
  // One unit at a time in a script, this took over a minute.
  assert.deepEqual(await Promise.race([page.evaluate(large), delay(20000, 'the page never answered', {ref: false})]), [true, true, true, true]);
  console.log('ok bytes as text');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
