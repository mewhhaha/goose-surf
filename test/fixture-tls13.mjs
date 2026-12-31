// A small TLS 1.3 server that can break one rule at a time, which real servers
// refuse to do. For X25519, TLS_AES_128_GCM_SHA256 and one certificate only.
import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { createServer } from 'node:net';

const join = (...parts) => Buffer.concat(parts.map(p => typeof p === 'number' ? Buffer.from([p]) : Buffer.from(p)));
const u16 = n => [n >> 8, n & 255], u24 = n => [n >> 16, n >> 8 & 255, n & 255];
const message = (kind, ...body) => { const data = join(...body); return join(kind, u24(data.length), data); };
const extension = (id, ...body) => { const data = join(...body); return join(u16(id), u16(data.length), data); };
const listed = (...extensions) => { const data = join(...extensions); return join(u16(data.length), data); };
const sha = data => createHash('sha256').update(data).digest();
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const expand = (secret, label, context, n = 32) =>
  hmac(secret, join(u16(n), 6 + label.length, 'tls13 ' + label, context.length, context, 1)).subarray(0, n);
const X25519 = Buffer.from('302a300506032b656e032100', 'hex');
const RETRY = Buffer.from('cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c', 'hex');
const [ALERT, HANDSHAKE, DATA] = [21, 22, 23];

class Direction {
  constructor(secret) { this.use(secret); }
  use(secret) { this.secret = secret; this.key = expand(secret, 'key', '', 16); this.iv = expand(secret, 'iv', '', 12); this.count = 0; }
  renew() { this.use(expand(this.secret, 'traffic upd', '')); }
  nonce() {
    const nonce = Buffer.from(this.iv);
    nonce.writeUInt32BE((nonce.readUInt32BE(8) ^ this.count++) >>> 0, 8);
    return nonce;
  }
  seal(kind, data, padding = 0) {
    const plain = join(data, kind, Buffer.alloc(padding)), head = join(DATA, 3, 3, u16(plain.length + 16));
    const c = createCipheriv('aes-128-gcm', this.key, this.nonce()).setAAD(head);
    return join(head, c.update(plain), c.final(), c.getAuthTag());
  }
  open(record) {
    const d = createDecipheriv('aes-128-gcm', this.key, this.nonce()).setAAD(record.subarray(0, 5)).setAuthTag(record.subarray(-16));
    const plain = join(d.update(record.subarray(5, -16)), d.final());
    let end = plain.length - 1;
    while (plain[end] === 0) end--;
    return { kind: plain[end], data: plain.subarray(0, end) };
  }
}

// `twist` names what to do differently. `answer(request, channel)` gets each
// request as text, and channel has send(), close(), say() for a handshake
// message and raw() for bytes as they are. `seen` collects what clients send.
export function tls13Server({ cert, key }, twist, answer) {
  const leaf = new X509Certificate(cert).raw, seen = [];
  const server = createServer(socket => {
    let buffer = Buffer.alloc(0), log = Buffer.alloc(0), stage = 'hello', reading, writing, later, updates = 0;
    const note = data => { log = join(log, data); return data; };
    const hello = record => {
      note(record.subarray(5));
      const session = record.subarray(43, 44 + record[43]);
      const mark = record.indexOf(Buffer.from([0, 51, 0, 38, 0, 36, 0, 29, 0, 32])) + 10;
      const own = generateKeyPairSync('x25519');
      const shared = diffieHellman({ privateKey: own.privateKey,
        publicKey: createPublicKey({ key: join(X25519, record.subarray(mark, mark + 32)), format: 'der', type: 'spki' }) });
      const answer = message(2, [3, 3], twist === 'retry' ? RETRY : randomBytes(32), session, [19, twist === 'cipher' ? 2 : 1], 0, listed(
        ...(twist === 'version' ? [] : twist === 'versions' ? [extension(43, [3, 3]), extension(43, [0, 1])] : [extension(43, [3, 4])]),
        extension(51, twist === 'retry' ? [0, 23] : join([0, 29, 0, 32], own.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)))));
      note(answer);
      socket.write(join(HANDSHAKE, 3, 3, u16(answer.length), answer));
      const zero = Buffer.alloc(32), empty = sha('');
      const secret = hmac(expand(hmac(zero, zero), 'derived', empty), shared), master = hmac(expand(secret, 'derived', empty), zero);
      reading = new Direction(expand(secret, 'c hs traffic', sha(log)));
      writing = new Direction(expand(secret, 's hs traffic', sha(log)));
      const flight = [note(message(8, listed(...(twist === 'extension' ? [extension(16, [0, 3, 2, 104, 50])] : []))))];
      if (twist === 'asks') flight.push(note(message(13, 0, listed(extension(13, [0, 2, 4, 3])))));
      if (twist !== 'anonymous') {
        flight.push(note(message(11, 0, u24(leaf.length + 5), u24(leaf.length), leaf, [0, 0])));
        const text = join(Buffer.alloc(64, 32), 'TLS 1.3, server CertificateVerify', 0, sha(log));
        const signer = twist === 'proof' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey : key;
        const signature = sign('sha256', text, signer);
        if (twist !== 'unproven') flight.push(note(message(15, [4, 3], u16(signature.length), signature)));
      }
      const tag = hmac(expand(writing.secret, 'finished', ''), sha(log));
      if (twist === 'finished') tag[0] ^= 1;
      flight.push(note(message(20, tag)));
      const data = join(...flight);
      if (twist === 'pieces') {
        // Messages cut at odd places, with padding and with the empty gesture of older versions.
        for (let i = 0; i < data.length; i += 97) socket.write(join([20, 3, 3, 0, 1, 1], writing.seal(HANDSHAKE, data.subarray(i, i + 97), i % 50)));
      } else socket.write(writing.seal(HANDSHAKE, data));
      later = { read: expand(master, 'c ap traffic', sha(log)), write: expand(master, 's ap traffic', sha(log)), tag: hmac(expand(reading.secret, 'finished', ''), sha(log)) };
      stage = 'finish';
    };
    const channel = {
      send: text => socket.write(writing.seal(DATA, Buffer.from(text))),
      say: (kind, ...body) => socket.write(writing.seal(HANDSHAKE, message(kind, ...body))),
      raw: bytes => socket.write(bytes),
      sealed: text => writing.seal(DATA, Buffer.from(text)),
      renew: () => writing.renew(),
      close: polite => { if (polite) socket.write(writing.seal(ALERT, [1, 0])); socket.end(); },
      updates: () => updates,
    };
    const take = record => {
      if (stage === 'hello') {
        if (record[0] !== HANDSHAKE) { seen.push({ plain: record[0] }); return socket.destroy(); }
        return hello(record);
      }
      if (record[0] === 20) return;
      const { kind, data } = record[0] === DATA ? reading.open(record) : { kind: record[0], data: record.subarray(5) };
      if (kind === ALERT) return void seen.push({ alert: data[1] });
      if (stage === 'finish') {
        if (kind !== HANDSHAKE || !data.subarray(4).equals(later.tag)) return socket.destroy();
        reading.use(later.read);
        writing.use(later.write);
        stage = 'open';
        channel.say(4, Buffer.alloc(8), 1, 7, u16(3), [1, 2, 3], [0, 0]);
      } else if (kind === HANDSHAKE) { updates++; reading.renew(); }
      else { seen.push({ request: String(data) }); answer(String(data), channel); }
    };
    socket.on('error', () => {});
    socket.on('data', data => {
      buffer = join(buffer, data);
      try {
        while (buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt16BE(3)) {
          const record = buffer.subarray(0, 5 + buffer.readUInt16BE(3));
          buffer = buffer.subarray(record.length);
          take(record);
        }
      } catch (error) { seen.push({ error: error.message }); socket.destroy(); }
    });
  });
  return Object.assign(server, { seen });
}
