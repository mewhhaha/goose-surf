// What crypto.subtle works on leaves the page as it is, and little of it doesn't
// leave at all. The answers are those of Node for data of many lengths, wherever
// it lies in its buffer and whatever happens to it after the call.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {constants, createCipheriv, createHash, createHmac, createPrivateKey, privateDecrypt} from 'node:crypto';
import {once} from 'node:events';
import {readFileSync, readdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
function noise(size, seed = 1) {
  const bytes = new Uint8Array(size);
  for (let i = 0, x = seed; i < size; i++) { x = Math.imul(x, 1664525) + 1013904223 | 0; bytes[i] = x >>> 24; }
  return bytes;
}
// Runs in the page: what each method makes of a view, as digests by the page itself.
async function results(view) {
  const s = crypto.subtle, raw = noise(32, 9), iv = noise(16, 8), out = [];
  const hex = data => Array.from(new Uint8Array(data), b => (b + 256).toString(16).slice(1)).join('');
  for (const hash of ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']) out.push(hex(await s.digest(hash, view)));
  for (const how of [{name: 'AES-GCM', iv: iv.subarray(0, 12), additionalData: iv}, {name: 'AES-CTR', counter: iv, length: 128}, {name: 'AES-CBC', iv}]) {
    const key = await s.importKey('raw', raw, how.name, false, ['encrypt', 'decrypt']), made = await s.encrypt(how, key, view), plain = await s.decrypt(how, key, made);
    if (!(made instanceof ArrayBuffer && plain instanceof ArrayBuffer)) out.push('no buffer');
    out.push(hex(await s.digest('SHA-256', made)), hex(await s.digest('SHA-1', plain)));
  }
  const key = await s.importKey('raw', raw, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']), mac = await s.sign('HMAC', key, view);
  return [...out, hex(mac), await s.verify('HMAC', key, mac, view)];
}
const digest = (hash, data) => createHash(hash).update(data).digest('hex');
const wanted = data => {
  const key = noise(32, 9), iv = noise(16, 8);
  const aes = (mode, iv, aad) => {
    const c = createCipheriv('aes-256-' + mode, key, iv);
    if (aad) c.setAAD(aad);
    return Buffer.concat([c.update(data), c.final(), ...(aad ? [c.getAuthTag()] : [])]);
  };
  return [...['sha1', 'sha256', 'sha384', 'sha512'].map(hash => digest(hash, data)),
    ...[aes('gcm', iv.subarray(0, 12), iv), aes('ctr', iv), aes('cbc', iv)].flatMap(made => [digest('sha256', made), digest('sha1', data)]),
    createHmac('sha256', key).update(data).digest('hex'), true];
};
// What the processes of pages have written so far.
const written = host => {
  const parents = new Map();
  for (const pid of readdirSync('/proc').filter(Number)) {
    try { parents.set(Number(pid), Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1])); } catch {}
  }
  let sum = 0;
  for (const [pid] of parents) {
    let p = parents.get(pid);
    while (p && p !== host.pid) p = parents.get(p);
    if (p) try { sum += Number(/^wchar: (\d+)/m.exec(readFileSync(`/proc/${pid}/io`, 'utf8'))[1]); } catch {}
  }
  return sum;
};

const server = createServer((req, res) => {
  res.setHeader('Content-Type', req.url === '/worker.js' ? 'text/javascript' : 'text/html');
  res.end(req.url === '/worker.js' ? `${noise};${results};onmessage = async ({data}) => postMessage(await results(noise(data, 3)));` :
    `<title>crypto</title><script>${noise};${results}</script>`);
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
let browser;
try {
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(30000);
  await page.goto(url);

  // Around what goes as text, what a block takes, what a job of the host starts at,
  // and what the page digests itself. The rest is another choice each time.
  const some = Array.from({length: 40}, () => Math.floor(3 ** (Math.random() * 11)));
  const sizes = [0, 1, 55, 56, 64, 111, 112, 128, 239, 240, 241, 255, 256, 257, 4096, 65536, 196607, 196608, 196609, 1048575, 1048576, 1048577, 2500001, ...some];
  const got = await page.evaluate(async sizes => {
    const out = [];
    for (const [i, size] of sizes.entries()) {
      const wide = new Uint8Array(size + 24), at = i % 4 * 8;
      wide.set(noise(size, i), Math.min(at, 24));
      const view = [() => noise(size, i).buffer, () => wide.subarray(at, at + size), () => new DataView(wide.buffer, at, size),
        () => size % 8 ? wide.subarray(at, at + size) : new Float64Array(wide.buffer, at, size / 8)][i % 4]();
      out.push(await results(view));
    }
    return out;
  }, sizes);
  sizes.forEach((size, i) => assert.deepEqual(got[i], wanted(noise(size, i)), `${size} bytes, kind ${i % 4}`));

  // The data is what it was at the time of the call, and the promises keep their order.
  for (const size of [100, 5000, 300000, 1200000]) {
    assert.deepEqual(await page.evaluate(async size => {
      const s = crypto.subtle, data = noise(size), hex = made => Array.from(new Uint8Array(made), b => (b + 256).toString(16).slice(1)).join('');
      const key = await s.importKey('raw', noise(32, 9), 'AES-CTR', false, ['encrypt', 'decrypt']), how = {name: 'AES-CTR', counter: new Uint8Array(16), length: 64};
      let early = true;
      const work = [s.digest('SHA-256', data).then(made => { if (early) throw Error('too early'); return made; }), s.encrypt(how, key, data)];
      data.fill(0);
      structuredClone(data, {transfer: [data.buffer]});
      await null;
      early = false;
      const [sum, made] = await Promise.all(work);
      return [hex(sum), hex(await s.digest('SHA-256', await s.decrypt(how, key, made))), hex(await s.digest('SHA-256', data))];
    }, size), [digest('sha256', noise(size)), digest('sha256', noise(size)), digest('sha256', '')], `${size} bytes changed after the call`);
  }
  assert.deepEqual(await page.evaluate(async () => {
    const s = crypto.subtle, name = work => work.then(() => 'done', e => e.name), key = await s.generateKey({name: 'AES-GCM', length: 128}, false, ['encrypt', 'decrypt']);
    const how = {name: 'AES-GCM', iv: new Uint8Array(12)}, large = new Uint8Array(3000), forged = new Uint8Array(await s.encrypt(how, key, large));
    forged[1000] ^= 1;
    return [await name(s.digest('SHA-256', new Uint8Array(new SharedArrayBuffer(3000)))), await name(s.digest('SHA-256', new ArrayBuffer(3000, {maxByteLength: 4000}))),
      await name(s.digest('SHA-256', 'text')), await name(s.digest('SHA-257', large)), await name(s.digest({name: 'sha-256'}, large)), await name(s.decrypt(how, key, forged)),
      await name(s.decrypt({name: 'AES-CBC', iv: new Uint8Array(16)}, key, large)), (await s.digest('SHA-1', large)).byteLength];
  }), ['TypeError', 'TypeError', 'TypeError', 'NotSupportedError', 'done', 'OperationError', 'InvalidAccessError', 20], 'errors');

  // RSA with more than a few bytes in and out, and wrapped keys of some length.
  const {jwk, sealed, verified, wrapped} = await page.evaluate(async () => {
    const s = crypto.subtle, rsa = {modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, message = noise(400000);
    const seal = await s.generateKey({name: 'RSA-OAEP', ...rsa}, true, ['encrypt', 'decrypt']), sign = await s.generateKey({name: 'RSA-PSS', ...rsa}, true, ['sign', 'verify']);
    const made = await s.encrypt('RSA-OAEP', seal.publicKey, noise(190)), signature = await s.sign({name: 'RSA-PSS', saltLength: 32}, sign.privateKey, message);
    const verify = data => s.verify({name: 'RSA-PSS', saltLength: 32}, sign.publicKey, signature, data), wrapped = [];
    const yes = await verify(message);
    message[399999] ^= 1;
    const wrap = await s.generateKey({name: 'AES-GCM', length: 256}, false, ['wrapKey', 'unwrapKey']), how = {name: 'AES-GCM', iv: new Uint8Array(12)};
    for (const format of ['raw', 'jwk']) {
      const secret = noise(3000), key = await s.importKey('raw', secret, {name: 'HMAC', hash: 'SHA-256'}, true, ['sign']);
      const back = await s.unwrapKey(format, await s.wrapKey(format, key, wrap, how), wrap, how, {name: 'HMAC', hash: 'SHA-256'}, true, ['sign']);
      wrapped.push(String(new Uint8Array(await s.exportKey('raw', back))) === String(secret));
    }
    return {jwk: await s.exportKey('jwk', seal.privateKey), sealed: [Array.from(new Uint8Array(made)), Array.from(new Uint8Array(await s.decrypt('RSA-OAEP', seal.privateKey, made)))],
      verified: [yes, await verify(message)], wrapped};
  });
  assert.deepEqual(privateDecrypt({key: createPrivateKey({key: jwk, format: 'jwk'}), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256'}, Buffer.from(sealed[0])), Buffer.from(noise(190)));
  assert.deepEqual([sealed[1], verified, wrapped], [Array.from(noise(190)), [true, false], [true, true]], 'RSA and wrapped keys');

  // Frames and workers, all at once.
  const frames = await page.evaluate(async () => {
    const one = document.createElement('iframe');
    one.src = '/';
    document.body.append(one);
    await new Promise(done => { one.onload = done; });
    const worker = size => new Promise(done => { const w = new Worker('/worker.js'); w.onmessage = ({data}) => done(data); w.postMessage(size); });
    const sizes = [20, 30000, 400000];
    return Promise.all(sizes.flatMap(size => [one.contentWindow.results(one.contentWindow.noise(size, 3)).then(all => all.filter(v => v !== 'no buffer')), results(noise(size, 3)), worker(size)]));
  });
  [20, 30000, 400000].forEach((size, i) => { for (let k = 0; k < 3; k++) assert.deepEqual(frames[i * 3 + k], wanted(noise(size, 3)), `${size} bytes, ${['frame', 'page', 'worker'][k]}`); });

  // As base64 the data takes a third more.
  for (const [work, size, least, most] of [[`s.digest('SHA-256', data)`, 1 << 20, 0, 10000], [`s.digest('SHA-256', data)`, 4e6, 4e6, 4.1e6],
    [`s.encrypt({name: 'AES-GCM', iv: new Uint8Array(12)}, aes, data)`, 4e6, 4e6, 4.1e6], [`s.sign('HMAC', mac, data)`, 4e6, 4e6, 4.1e6]]) {
    await page.evaluate(async size => {
      window.s = crypto.subtle;
      window.data = new Uint8Array(size);
      window.aes = await s.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['encrypt']);
      window.mac = await s.importKey('raw', new Uint8Array(32), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    }, size);
    const before = written(host);
    await page.evaluate(`${work}.then(() => 1)`);
    const took = written(host) - before;
    assert.ok(took >= least && took < most, `${work}: the page's process wrote ${took} bytes for ${size}`);
  }

  // A page that leaves in the middle of it takes nothing along.
  const other = await (await browser.newContext()).newPage();
  await other.goto(url);
  for (let i = 0; i < 3; i++) {
    await page.evaluate(async () => {
      const s = crypto.subtle, key = await s.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['encrypt']);
      for (let i = 0; i < 4; i++) s.encrypt({name: 'AES-GCM', iv: new Uint8Array(12)}, key, new Uint8Array(3e6));
    });
    await page.goto(url + '?' + i);
    assert.deepEqual(await other.evaluate(() => results(noise(300000, 5))), wanted(noise(300000, 5)));
  }
  assert.deepEqual(await page.evaluate(() => results(noise(300000, 6))), wanted(noise(300000, 6)));
  console.log('crypto.subtle works on raw bytes, and its answers are right');
} finally {
  await browser?.close().catch(() => {});
  host.kill();
  server.close();
}
