// Signatures and shared secrets on the NIST curves, Ed25519 and X25519 against
// Node's crypto, with private keys at the edges of what a window of bits holds,
// RSA keys of several lengths, and what a signature costs on the native host.
// KS_HOST names a native host; without it the Node host runs.
import {spawn} from 'node:child_process';
import {createECDH, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, sign, verify} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let host, browser, passed = 0, failed = 0;
const check = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { passed++; return; }
  failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
// Only a secure context has crypto.subtle, and 127.0.0.1 is one.
const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>crypto</title>'); }).listen(0, '127.0.0.1');
await once(server, 'listening');

const message = Buffer.from('sample');
const curves = [
  ['P-256', 'prime256v1', 32, 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n],
  ['P-384', 'secp384r1', 48, 0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973n],
  ['P-521', 'secp521r1', 66, 0x1fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409n],
];
const jobs = [];
for (const [namedCurve, node, width, order] of curves) {
  const peer = generateKeyPairSync('ec', {namedCurve});
  for (const d of [1n, 2n, 15n, 16n, 17n, 1n << 100n, (1n << 100n) - 1n, order >> 1n, order - 17n, order - 16n, order - 2n, order - 1n]) {
    const raw = Buffer.from(d.toString(16).padStart(2 * width, '0'), 'hex'), pair = createECDH(node);
    pair.setPrivateKey(raw);
    const point = pair.getPublicKey(), part = bytes => bytes.toString('base64url');
    const jwk = {kty: 'EC', crv: namedCurve, x: part(point.subarray(1, 1 + width)), y: part(point.subarray(1 + width)), d: part(raw)};
    const key = createPrivateKey({key: jwk, format: 'jwk'});
    jobs.push({name: `${namedCurve}, ${d < 1n << 101n ? d : 'the order - ' + (order - d)}`, key, sign: {name: 'ECDSA', namedCurve, hash: 'SHA-256'}, agree: {name: 'ECDH', namedCurve}, jwk,
      peer: peer.publicKey.export({format: 'jwk'}), secret: diffieHellman({privateKey: key, publicKey: peer.publicKey}).toString('hex')});
  }
}
const ed = generateKeyPairSync('ed25519').privateKey, x = generateKeyPairSync('x25519').privateKey, xPeer = generateKeyPairSync('x25519').publicKey;
jobs.push({name: 'Ed25519', key: ed, sign: {name: 'Ed25519'}, jwk: ed.export({format: 'jwk'})});
jobs.push({name: 'X25519', key: x, agree: {name: 'X25519'}, jwk: x.export({format: 'jwk'}), peer: xPeer.export({format: 'jwk'}), secret: diffieHellman({privateKey: x, publicKey: xPeer}).toString('hex')});
for (const modulusLength of [1024, 2048, 4096]) {
  const key = generateKeyPairSync('rsa', {modulusLength}).privateKey;
  jobs.push({name: `RSA with ${modulusLength} bits`, key, sign: {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, jwk: key.export({format: 'jwk'})});
}
const signedByNode = key => sign(key.asymmetricKeyType.startsWith('ed') ? null : 'sha256', message, {key, dsaEncoding: 'ieee-p1363'});

// Runs in the page.
async function answers({jobs, message}) {
  const s = crypto.subtle, out = [], bytes = hex => Uint8Array.from(hex.match(/../g), h => parseInt(h, 16));
  const hex = data => Array.from(new Uint8Array(data), b => (b + 256).toString(16).slice(1)).join('');
  const data = bytes(message);
  for (const {sign, agree, jwk, peer, theirs} of jobs) {
    const row = {}, {d, p, q, dp, dq, qi, ...open} = jwk;
    if (sign) {
      row.ours = hex(await s.sign(sign, await s.importKey('jwk', jwk, sign, false, ['sign']), data));
      const key = await s.importKey('jwk', open, sign, false, ['verify']), signature = bytes(theirs);
      row.right = await s.verify(sign, key, signature, data);
      signature[signature.length >> 1] ^= 4;
      row.wrong = await s.verify(sign, key, signature, data);
    }
    if (agree) row.secret = hex(await s.deriveBits({name: agree.name, public: await s.importKey('jwk', peer, agree, false, [])}, await s.importKey('jwk', jwk, agree, false, ['deriveBits']), null));
    out.push(row);
  }
  return out;
}
// How many times as long as a signature with a 2048-bit RSA key does checking
// one on P-256 take? The best of several runs, so that a busy machine matters less.
async function cost() {
  const s = crypto.subtle, data = new Uint8Array(32), EC = {name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256'};
  const RSA = {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1])};
  const ec = await s.generateKey(EC, false, ['sign', 'verify']), rsa = await s.generateKey(RSA, false, ['sign']), made = await s.sign(EC, ec.privateKey, data);
  const best = async run => { let least = Infinity; for (let i = 0; i < 15; i++) { const start = performance.now(); await run(); least = Math.min(least, performance.now() - start); } return least; };
  return await best(() => s.verify(EC, ec.publicKey, made, data)) / await best(() => s.sign(RSA, rsa.privateKey, data));
}

try {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await (await browser.newContext()).newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const rows = await page.evaluate(answers, {message: message.toString('hex'), jobs: jobs.map(({key, ...job}) => ({...job, theirs: job.sign && signedByNode(key).toString('hex')}))});
  jobs.forEach(({name, key, sign, secret}, i) => {
    const {ours, right, wrong} = rows[i];
    if (sign) {
      check(`${name}: Node accepts the signature`, verify(sign.name === 'Ed25519' ? null : 'sha256', message, {key: createPublicKey(key), dsaEncoding: 'ieee-p1363'}, Buffer.from(ours, 'hex')), true);
      check(`${name}: Node's signature, and a changed one`, [right, wrong], [true, false]);
    }
    if (secret) check(`${name}: the shared secret`, rows[i].secret, secret);
  });
  // About a seventh. It was 0.6 while every number took the room of the longest RSA key.
  if (native) {
    const ratio = await page.evaluate(cost);
    check(`checking on P-256 costs less than a third of signing with RSA (${ratio.toFixed(2)})`, ratio < 1 / 3, true);
  }
  console.log(`${passed} passed, ${failed} failed`);
} catch (e) {
  failed++; console.log(e.message);
} finally {
  await browser?.close();
  host?.kill();
  server.close();
}
process.exitCode = failed ? 1 : 0;
