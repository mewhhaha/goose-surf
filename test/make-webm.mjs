// WebM files for tests, put together from their parts.
import { readFileSync } from 'node:fs';

export const number = (n, size) => { const b = Buffer.alloc(size); if (size > 6) b.writeBigUInt64BE(BigInt(n)); else b.writeUIntBE(n, 0, size); return b; };
export const id = n => { const s = n.toString(16); return Buffer.from(s.padStart(s.length + 1 & ~1, '0'), 'hex'); };
export const UNKNOWN = Buffer.from([1, 255, 255, 255, 255, 255, 255, 255]);
export const part = (name, ...body) => {
  const b = Buffer.concat(body.map(x => typeof x === 'string' ? Buffer.from(x) : x)), size = Buffer.alloc(8);
  size.writeBigUInt64BE(1n << 56n | BigInt(b.length));
  return Buffer.concat([id(name), size, b]);
};
export const time = ms => part(0xe7, number(ms, 4));
// What a block holds: its track, when it is shown after its cluster's time, flags and data.
export const block = (ms, flags, data, track = 1) => Buffer.concat([Buffer.from([128 | track]), number(ms & 65535, 2), Buffer.from([flags]), data]);
// A file around clusters. Without a length it says none.
export const file = (clusters, { w = 64, h = 48, length } = {}) => {
  const long = Buffer.alloc(8); long.writeDoubleBE(length ?? 0);
  return Buffer.concat([part(0x1a45dfa3, part(0x4282, 'webm')), part(0x18538067, part(0x1549a966, part(0x2ad7b1, number(1000000, 3)), ...length === undefined ? [] : [part(0x4489, long)]),
    part(0x1654ae6b, part(0xae, part(0xd7, number(1, 1)), part(0x83, number(1, 1)), part(0x86, 'V_VP8'), part(0xe0, part(0xb0, number(w, 2)), part(0xba, number(h, 2))))), ...clusters)]);
};
// packets: [bytes, whether it is a key picture]; `ms` apart, `many` in a cluster.
// `beside` gives more elements for each picture.
export const webm = (packets, w, h, ms, many = 25, beside = () => []) => {
  const clusters = [];
  for (let i = 0; i < packets.length; i += many)
    clusters.push(part(0x1f43b675, time(i * ms), ...packets.slice(i, i + many).flatMap(([bytes, key], j) => [part(0xa3, block(j * ms, key ? 128 : 0, bytes)), ...beside(j * ms)])));
  return file(clusters, { w, h, length: packets.length * ms });
};
// 90 VP8 pictures of 64x48, a key one every 30, of ffmpeg's moving test picture.
export const pictures = () => {
  const ivf = readFileSync(new URL('fixtures/film-vp8.ivf', import.meta.url)), film = [];
  for (let at = 32; at < ivf.length;) {
    const size = ivf.readUInt32LE(at), bytes = ivf.subarray(at + 12, at += 12 + size);
    film.push([bytes, !(bytes[0] & 1)]);
  }
  return film;
};
