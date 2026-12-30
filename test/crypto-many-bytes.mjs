// AES, HMAC and digests over data of many lengths: published answers, the same
// results as Node's crypto, and that long work lets other pages go on.
// KS_HOST names a native host; without it the Node host runs.
import {spawn} from 'node:child_process';
import {createCipheriv, createHash, createHmac} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let browser, passed = 0, failed = 0;
const check = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { passed++; return; }
  failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
// Only a secure context has crypto.subtle, and 127.0.0.1 is one.
const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>crypto</title>'); }).listen(0, '127.0.0.1');
await once(server, 'listening');

// NIST SP 800-38A F.2 and F.5: four blocks with each length of key.
const PLAIN = '6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710';
const KEYS = ['2b7e151628aed2a6abf7158809cf4f3c', '8e73b0f7da0e6452c810f32b809079e562f8ead2522c6b7b', '603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4'];
const published = [
  ...['7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b273bed6b8e3c1743b7116e69e222295163ff1caa1681fac09120eca307586e1a7',
    '4f021db243bc633d7178183a9fa071e8b4d9ada9ad7dedf4e5e738763f69145a571b242012fb7ae07fa9baac3df102e008b0e27988598881d920a9e64f5615cd',
    'f58c4c04d6e5f1ba779eabfb5f7bfbd69cfc4e967edb808d679f777bc6702c7d39f23369a9d9bacfa530e26304231461b2eb05e2c39be9fcda6c19078c6a9d1b',
  ].map((want, i) => ({name: 'AES-CBC', key: KEYS[i], iv: '000102030405060708090a0b0c0d0e0f', plain: PLAIN, want})),
  ...['874d6191b620e3261bef6864990db6ce9806f66b7970fdff8617187bb9fffdff5ae4df3edbd5d35e5b4f09020db03eab1e031dda2fbe03d1792170a0f3009cee',
    '1abc932417521ca24f2b0459fe7e6e0b090339ec0aa6faefd5ccc2c6f4ce8e941e36b26bd1ebc670d1bd1d665620abf74f78a7f6d29809585a97daec58c6b050',
    '601ec313775789a5b7a7f504bbf3d228f443e3ca4d62b59aca84e990cacaf5c52b0930daa23de94ce87017ba2d84988ddfc9c58db67aada613c2dd08457941a6',
  ].map((want, i) => ({name: 'AES-CTR', key: KEYS[i], iv: 'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff', plain: PLAIN, want})),
  // The GCM specification by McGrew and Viega, test cases 1, 4 and 6. The last has an IV of 60 bytes.
  {name: 'AES-GCM', key: '00'.repeat(16), iv: '00'.repeat(12), plain: '', want: '58e2fccefa7e3061367f1d57a4e7455a'},
  ...[['cafebabefacedbaddecaf888', '42831ec2217774244b7221b784d0d49ce3aa212f2c02a4e035c17e2329aca12e21d514b25466931c7d8f6a5aac84aa051ba30b396a0aac973d58e0915bc94fbc3221a5db94fae95ae7121a47'],
    ['9313225df88406e555909c5aff5269aa6a7a9538534f7da1e4c303d2a318a728c3c0c95156809539fcf0e2429a6b525416aedbf5a0de6a57a637b39b', '8ce24998625615b603a033aca13fb894be9112a5c3a211a8ba262a3cca7e2ca701e4a9a4fba43c90ccdcb281d48c7c6fd62875d2aca417034c34aee5619cc5aefffe0bfa462af43c1699d050'],
  ].map(([iv, want]) => ({name: 'AES-GCM', key: 'feffe9928665731c6d6a8f9467308308', iv, aad: 'feedfacedeadbeeffeedfacedeadbeefabaddad2', want,
    plain: 'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39'})),
];
// Around a block, four blocks, and what the native host leaves to a job.
const LENGTHS = [0, 1, 15, 16, 17, 63, 64, 65, 1000, 196605, 196608, 196609, 1000003];
const bytesOf = n => Uint8Array.from({length: n}, (_, i) => i * 7 ^ i >> 5);
const sha = data => createHash('sha256').update(data).digest('hex');
const expected = LENGTHS.map(n => {
  const data = bytesOf(n), key = bytesOf(32);
  const aes = (mode, iv) => { const c = createCipheriv('aes-256-' + mode, key, iv); return Buffer.concat([c.update(data), c.final(), ...(mode === 'gcm' ? [c.getAuthTag()] : [])]); };
  return [sha(aes('gcm', bytesOf(12))), sha(aes('ctr', Buffer.alloc(16, 255))), sha(aes('cbc', bytesOf(16))),
    ...['sha1', 'sha256', 'sha384', 'sha512'].flatMap(h => [createHash(h).update(data).digest('hex'), createHmac(h, key).update(data).digest('hex')])];
});

// Runs in the page.
async function answers({published, lengths}) {
  const s = crypto.subtle, results = [], known = [];
  const bytes = hex => Uint8Array.from(hex.match(/../g) ?? [], h => parseInt(h, 16));
  const hex = data => Array.from(new Uint8Array(data), b => (b + 256).toString(16).slice(1)).join('');
  const bytesOf = n => Uint8Array.from({length: n}, (_, i) => i * 7 ^ i >> 5);
  const params = (name, iv, aad = new Uint8Array(0)) => name === 'AES-CTR' ? {name, counter: iv, length: 128} : name === 'AES-GCM' ? {name, iv, additionalData: aad} : {name, iv};
  const aesKey = (name, raw) => s.importKey('raw', raw, name, false, ['encrypt', 'decrypt']);
  const refused = work => work.then(() => 'accepted', e => e.name);
  for (const {name, key, iv, aad, plain} of published) {
    const k = await aesKey(name, bytes(key)), how = params(name, bytes(iv), bytes(aad ?? ''));
    const made = await s.encrypt(how, k, bytes(plain));
    // CBC adds a block of padding, which the published answers leave out.
    known.push([hex(made).slice(0, name === 'AES-CBC' ? plain.length : undefined), hex(await s.decrypt(how, k, made))]);
  }
  const forged = [], back = [], signed = [];
  for (const n of lengths) {
    const data = bytesOf(n), raw = bytesOf(32), row = [];
    for (const how of [params('AES-GCM', bytesOf(12)), params('AES-CTR', new Uint8Array(16).fill(255)), params('AES-CBC', bytesOf(16))]) {
      const k = await aesKey(how.name, raw), made = await s.encrypt(how, k, data);
      row.push(hex(await s.digest('SHA-256', made)));
      const plain = new Uint8Array(await s.decrypt(how, k, made));
      back.push(plain.length === n && plain.every((b, i) => b === data[i]));
      if (how.name === 'AES-GCM') {
        const changed = new Uint8Array(made);
        changed[n >> 1] ^= 1;
        forged.push(await refused(s.decrypt(how, k, changed)));
      }
    }
    for (const hash of ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']) {
      const k = await s.importKey('raw', raw, {name: 'HMAC', hash}, false, ['sign', 'verify']), mac = await s.sign('HMAC', k, data);
      row.push(hex(await s.digest(hash, data)), hex(mac));
      const other = Uint8Array.from(data.length ? data : [0]);
      other[n >> 1] ^= 128;
      signed.push([await s.verify('HMAC', k, mac, data), await s.verify('HMAC', k, mac, other)]);
    }
    results.push(row);
  }
  return {known, results, back, forged, signed};
}

let host;
try {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const open = async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    return page;
  };
  const page = await open(), other = await open();
  const {known, results, back, forged, signed} = await page.evaluate(answers, {published, lengths: LENGTHS});
  published.forEach(({name, key, plain, want}, i) => check(`${name} with a key of ${key.length * 4} bits`, known[i], [want, plain]));
  LENGTHS.forEach((n, i) => check(`${n} bytes`, results[i], expected[i]));
  check('decryption gives the data back', back.every(ok => ok), true);
  check('GCM refuses changed data', new Set(forged).size === 1 && forged[0], 'OperationError');
  check('HMAC tells data apart', signed.every(([same, changed]) => same && !changed), true);

  // The host has all of the data before it answers the other page. The work can
  // still be done first, but not every time: a host that stood still for it
  // would never answer before.
  for (const work of [`s.encrypt({name: 'AES-GCM', iv: new Uint8Array(12)}, aes, data)`, `s.digest('SHA-512', data)`, `s.sign('HMAC', mac, data)`]) {
    let state, end;
    for (let i = 0; i < 10 && state !== 'working'; i++) {
      await page.evaluate(`(async () => {
        const s = crypto.subtle, data = new Uint8Array(24 << 20), usages = ['encrypt'];
        const aes = await s.importKey('raw', new Uint8Array(32), 'AES-GCM', false, usages), mac = await s.importKey('raw', new Uint8Array(32), {name: 'HMAC', hash: 'SHA-512'}, false, ['sign']);
        window.state = 'working';
        ${work}.then(() => state = 'done', e => state = e.name);
      })()`);
      await other.evaluate(() => 1);
      state = await page.evaluate(() => state);
      await page.waitForFunction(() => state !== 'working', null, {timeout: 60000});
      end = await page.evaluate(() => state);
      if (end !== 'done') break;
    }
    // Node can be done with AES before the other page asks, and then passes on 24 MB.
    if (native || !work.includes('encrypt')) check(`${work}: another page goes on`, state, 'working');
    check(`${work}: the answer comes`, end, 'done');
  }

  // One page keeps as many jobs going as the native host runs at once, and more.
  // Work on bytes doesn't wait for them. Node leaves both to the same threads.
  if (native) {
    const busy = await open();
    await busy.evaluate(async () => {
      const key = await crypto.subtle.importKey('raw', new Uint8Array(8), 'PBKDF2', false, ['deriveBits']);
      for (let i = 0; i < 20; i++) crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(8), iterations: 2e9}, key, 256).catch(() => {});
    });
    check('work on bytes beside endless jobs', await other.evaluate(async () => {
      const s = crypto.subtle, data = new Uint8Array(300000), late = new Promise(done => setTimeout(done, 10000, 'too late'));
      const aes = await s.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['encrypt']), mac = await s.importKey('raw', new Uint8Array(32), {name: 'HMAC', hash: 'SHA-512'}, false, ['sign']);
      const work = Promise.all([s.digest('SHA-256', data), s.encrypt({name: 'AES-GCM', iv: new Uint8Array(12)}, aes, data), s.sign('HMAC', mac, data)]);
      return Promise.race([work.then(all => all.map(made => made.byteLength)), late]);
    }), [32, 300016, 64]);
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
