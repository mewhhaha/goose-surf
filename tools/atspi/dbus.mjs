// One connection to a D-Bus message bus over a socket of this machine: as much
// of the protocol as a provider of objects needs.
// https://dbus.freedesktop.org/doc/dbus-specification.html
import { createConnection } from 'node:net';

const LIMIT = 16 * 1024 * 1024, DEPTH = 32;
const ALIGN = { y: 1, g: 1, v: 1, n: 2, q: 2, b: 4, i: 4, u: 4, s: 4, o: 4, a: 4, h: 4, x: 8, t: 8, d: 8, '(': 8, '{': 8 };
const KINDS = { call: 1, reply: 2, error: 3, signal: 4 }, FIELDS = { path: 1, interface: 2, member: 3, error: 4, replyTo: 5, destination: 6, sender: 7, signature: 8 };
const TYPES = { path: 'o', interface: 's', member: 's', error: 's', replyTo: 'u', destination: 's', sender: 's', signature: 'g' };

export class BusError extends Error {
  constructor(name, message) { super(message); this.name = name; }
}
export class Variant {
  constructor(signature, value) { this.signature = signature; this.value = value; }
}

// Splits a signature into its complete types.
const split = signature => {
  const types = [];
  for (let i = 0; i < signature.length;) {
    const start = i;
    while (signature[i] === 'a') i++;
    if (signature[i] === '(' || signature[i] === '{') {
      let open = 0;
      do { if (i >= signature.length) throw new Error(`bad signature ${signature}`); if ('({'.includes(signature[i])) open++; else if (')}'.includes(signature[i])) open--; i++; } while (open);
      // An entry of no size would make an array of them endless.
      if (signature[i - 2] === '(') throw new Error(`bad signature ${signature}`);
    } else if (ALIGN[signature[i]]) i++; else throw new Error(`bad signature ${signature}`);
    types.push(signature.slice(start, i));
  }
  return types;
};

class Writer {
  parts = []; length = 0;
  put(buffer) { this.parts.push(buffer); this.length += buffer.length; }
  pad(to) { const gap = -this.length & to - 1; if (gap) this.put(Buffer.alloc(gap)); }
  number(type, value) {
    const buffer = Buffer.alloc(ALIGN[type]);
    if (type === 'y') buffer.writeUInt8(value);
    else if (type === 'n') buffer.writeInt16LE(value);
    else if (type === 'q') buffer.writeUInt16LE(value);
    else if (type === 'i') buffer.writeInt32LE(value);
    else if (type === 'x') buffer.writeBigInt64LE(BigInt(value));
    else if (type === 't') buffer.writeBigUInt64LE(BigInt(value));
    else if (type === 'd') buffer.writeDoubleLE(value);
    else buffer.writeUInt32LE(Number(value));
    this.pad(buffer.length);
    this.put(buffer);
  }
  write(signature, values) { split(signature).forEach((type, i) => this.one(type, values[i])); }
  one(type, value) {
    const code = type[0];
    if (code === 's' || code === 'o') {
      // No string on the bus has a null in it or half of a surrogate pair.
      const text = Buffer.from(String(value).toWellFormed().replaceAll('\0', '\ufffd'));
      this.number('u', text.length);
      this.put(Buffer.concat([text, Buffer.alloc(1)]));
    } else if (code === 'g') { const text = Buffer.from(value, 'latin1'); this.put(Buffer.concat([Buffer.from([text.length]), text, Buffer.alloc(1)])); }
    else if (code === 'v') { this.one('g', value.signature); this.one(value.signature, value.value); }
    else if (code === 'a') {
      const item = type.slice(1);
      this.pad(4);
      const size = Buffer.alloc(4);
      this.put(size);
      this.pad(ALIGN[item[0]]);
      const start = this.length;
      for (const entry of item[0] === '{' && !Array.isArray(value) ? Object.entries(value) : value) this.one(item, entry);
      size.writeUInt32LE(this.length - start);
    } else if (code === '(' || code === '{') { this.pad(8); this.write(type.slice(1, -1), value); }
    else this.number(code, value);
  }
  done() { return Buffer.concat(this.parts); }
}

class Reader {
  at = 0;
  constructor(buffer, little) { this.buffer = buffer; this.little = little; }
  take(n) {
    if (n < 0 || this.at + n > this.buffer.length) throw new Error('a message ends early');
    this.at += n;
    return this.buffer.subarray(this.at - n, this.at);
  }
  pad(to) { this.take(-this.at & to - 1); }
  number(type) {
    const size = ALIGN[type];
    this.pad(size);
    const from = this.take(size), view = new DataView(from.buffer, from.byteOffset, size), { little } = this;
    if (type === 'y') return view.getUint8(0);
    if (type === 'n') return view.getInt16(0, little);
    if (type === 'q') return view.getUint16(0, little);
    if (type === 'i') return view.getInt32(0, little);
    if (type === 'x') return view.getBigInt64(0, little);
    if (type === 't') return view.getBigUint64(0, little);
    if (type === 'd') return view.getFloat64(0, little);
    const value = view.getUint32(0, little);
    return type === 'b' ? value !== 0 : value;
  }
  read(signature, depth = 0) { return split(signature).map(type => this.one(type, depth)); }
  one(type, depth) {
    if (depth > DEPTH) throw new Error('a message nests too deeply');
    const code = type[0];
    if (code === 's' || code === 'o') { const text = this.take(this.number('u')).toString('utf8'); this.take(1); return text; }
    if (code === 'g') { const text = this.take(this.number('y')).toString('latin1'); this.take(1); return text; }
    if (code === 'v') {
      const signature = this.one('g', depth), types = split(signature);
      if (types.length !== 1) throw new Error('a variant has no single type');
      return new Variant(signature, this.one(signature, depth + 1));
    }
    if (code === 'a') {
      const item = type.slice(1), size = this.number('u');
      this.pad(ALIGN[item[0]]);
      const end = this.at + size, list = [];
      if (end > this.buffer.length) throw new Error('a message ends early');
      while (this.at < end) list.push(this.one(item, depth + 1));
      if (this.at !== end) throw new Error('an array goes past its end');
      return item[0] === '{' ? Object.fromEntries(list) : list;
    }
    if (code === '(' || code === '{') { this.pad(8); return this.read(type.slice(1, -1), depth + 1); }
    return this.number(code);
  }
}

export const encode = (kind, serial, fields, signature = '', body = []) => {
  const content = new Writer(), head = new Writer();
  content.write(signature, body);
  const said = Object.entries(signature ? { ...fields, signature } : fields).filter(([, value]) => value !== undefined);
  head.write('yyyyuua(yv)', [0x6c, KINDS[kind], kind === 'call' ? 0 : 1, 1, content.length, serial, said.map(([name, value]) => [FIELDS[name], new Variant(TYPES[name], value)])]);
  head.pad(8);
  return Buffer.concat([head.done(), content.done()]);
};

// The length of the message that a buffer begins with, or 0 when it can't tell yet.
const measure = buffer => {
  if (buffer.length < 16) return 0;
  if (buffer[0] !== 0x6c && buffer[0] !== 0x42 || buffer[3] !== 1) throw new Error('not a D-Bus message');
  const read = at => (buffer[0] === 0x6c ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at)), fields = read(12);
  const total = 16 + fields + (-fields & 7) + read(4);
  if (total > LIMIT) throw new Error('a message is too large');
  return total;
};
export const decode = buffer => {
  const reader = new Reader(buffer, buffer[0] === 0x6c);
  const [, kind, flags, , , serial, fields] = reader.read('yyyyuua(yv)'), message = { kind: Object.keys(KINDS)[kind - 1], flags, serial };
  for (const [code, { value }] of fields) { const name = Object.keys(FIELDS)[code - 1]; if (name) message[name] = value; }
  reader.pad(8);
  // Alignment in the body counts from its own start, which is a multiple of 8.
  message.body = message.signature ? reader.read(message.signature) : [];
  return message;
};

// The file or the abstract name of the first local socket in a bus address.
export const socketPath = address => {
  for (const one of String(address).split(';')) {
    const [, options] = /^unix:(.*)$/.exec(one) ?? [];
    if (options === undefined) continue;
    for (const option of options.split(',')) {
      const [, key, value] = /^(path|abstract)=(.+)$/.exec(option) ?? [];
      if (key) return (key === 'abstract' ? '\0' : '') + decodeURIComponent(value);
    }
  }
  throw new Error(`not the address of a bus on this machine: ${address}`);
};

export class Bus {
  // Set by whoever provides objects: takes a call and returns [signature, values].
  answer = () => { throw new BusError('org.freedesktop.DBus.Error.UnknownObject', 'nothing is here'); };
  heard = () => {};
  closed = false;
  #socket; #serial = 1; #waiting = new Map(); #buffer = Buffer.alloc(0);
  static async connect(address) {
    const bus = new Bus(), socket = bus.#socket = createConnection({ path: socketPath(address) });
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
    socket.on('error', () => {});
    socket.write(`\0AUTH EXTERNAL ${Buffer.from(String(process.getuid())).toString('hex')}\r\n`);
    await new Promise((resolve, reject) => {
      let said = '';
      const more = data => {
        said += data.toString('latin1');
        if (!said.includes('\r\n')) return;
        socket.off('data', more);
        if (said.startsWith('OK ')) resolve(); else reject(new Error(`the bus refuses this user: ${said.trim()}`));
      };
      socket.on('data', more);
      socket.once('close', () => reject(new Error('the bus closed the connection')));
    });
    socket.write('BEGIN\r\n');
    socket.on('data', data => bus.#receive(data));
    socket.on('close', () => bus.#end());
    [bus.name] = await bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'Hello');
    return bus;
  }
  call(destination, path, iface, member, signature = '', body = []) {
    if (this.closed) return Promise.reject(new Error('the bus has gone'));
    const serial = this.#send('call', { path, interface: iface, member, destination }, signature, body);
    return new Promise((resolve, reject) => this.#waiting.set(serial, { resolve, reject }));
  }
  signal(path, iface, member, signature, body) { if (!this.closed) this.#send('signal', { path, interface: iface, member }, signature, body); }
  close() { this.#socket.end(); this.#end(); }
  #send(kind, fields, signature, body) {
    const serial = this.#serial++;
    this.#socket.write(encode(kind, serial, fields, signature, body));
    return serial;
  }
  #receive(data) {
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, data]) : data;
    try {
      for (let size; (size = measure(this.#buffer)) && size <= this.#buffer.length;) {
        const message = this.#buffer.subarray(0, size);
        this.#buffer = this.#buffer.subarray(size);
        this.#take(decode(message));
      }
    } catch { this.#socket.destroy(); }
  }
  #take(message) {
    if (message.kind === 'call') { this.#reply(message); return; }
    if (message.kind === 'signal') { this.heard(message); return; }
    // Kinds of message that aren't known have to be ignored.
    if (!message.kind) return;
    const waiting = this.#waiting.get(message.replyTo);
    this.#waiting.delete(message.replyTo);
    if (message.kind === 'error') waiting?.reject(new BusError(message.error, String(message.body[0] ?? message.error)));
    else waiting?.resolve(message.body);
  }
  async #reply(message) {
    const to = { replyTo: message.serial, destination: message.sender };
    // The caller may want no reply.
    const reply = (...rest) => { if (!(message.flags & 1) && !this.closed) this.#send(...rest); };
    // An answer may be one that its type can't hold, and that is an error too.
    try { const [signature = '', body = []] = await this.answer(message) ?? []; reply('reply', to, signature, body); } catch (error) {
      reply('error', { ...to, error: error instanceof BusError ? error.name : 'org.freedesktop.DBus.Error.Failed' }, 's', [error?.message ?? error]);
    }
  }
  #end() {
    if (this.closed) return;
    this.closed = true;
    for (const { reject } of this.#waiting.values()) reject(new Error('the bus has gone'));
    this.#waiting.clear();
  }
}
