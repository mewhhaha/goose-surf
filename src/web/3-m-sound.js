// How long a sound file is. Nothing here plays through speakers, so the packets
// themselves are never decoded. `total` is the file's length where the bytes
// are only its start, or 0. Returns null while more of the file is needed.
const MP3_RATES = [44100, 48000, 32000];
const MP3_BITS = [[0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]];
const ascii = (bytes, at, n) => String.fromCharCode(...bytes.subarray(at, at + n));
// The MPEG audio frame at a place: its size, samples, rate and bits a second.
const mp3Frame = (bytes, i) => {
  if (i + 4 > bytes.length || bytes[i] !== 255 || (bytes[i + 1] & 0xe6) !== 0xe2) return null;
  const version = bytes[i + 1] >> 3 & 3, bits = bytes[i + 2] >> 4, rate = bytes[i + 2] >> 2 & 3;
  if (version === 1 || !bits || bits === 15 || rate === 3) return null;
  const first = version === 3, hz = MP3_RATES[rate] >> (first ? 0 : version === 2 ? 1 : 2);
  const kbps = MP3_BITS[first ? 0 : 1][bits], samples = first ? 1152 : 576;
  return { size: Math.floor(samples * 125 * kbps / hz) + (bytes[i + 2] >> 1 & 1), samples, hz, kbps, side: first ? (bytes[i + 3] >> 6 === 3 ? 17 : 32) : bytes[i + 3] >> 6 === 3 ? 9 : 17 };
};
const mp3Length = (bytes, total) => {
  let i = 0;
  if (ascii(bytes, 0, 3) === 'ID3' && bytes.length > 10) i = 10 + (bytes[6] << 21 | bytes[7] << 14 | bytes[8] << 7 | bytes[9]);
  if (total && i + 4096 > bytes.length) return null;
  while (i < bytes.length) {
    const f = mp3Frame(bytes, i);
    if (f && (i + f.size + 4 > bytes.length || mp3Frame(bytes, i + f.size))) break;
    if (++i > 1 << 20) return NaN;
  }
  const f = mp3Frame(bytes, i);
  if (!f) return total ? null : NaN;
  // The first frame of files with varying bit rates says how many there are.
  const x = i + 4 + f.side, mark = ascii(bytes, x, 4);
  if ((mark === 'Xing' || mark === 'Info') && bytes[x + 7] & 1) {
    const n = (bytes[x + 8] << 24 | bytes[x + 9] << 16 | bytes[x + 10] << 8 | bytes[x + 11]) >>> 0;
    if (n) return n * f.samples / f.hz;
  }
  if (total) return (total - i) / (f.kbps * 125);
  let samples = 0;
  for (let g; (g = mp3Frame(bytes, i)); i += g.size) samples += g.samples;
  return samples / f.hz;
};
const waveLength = (bytes, total) => {
  const u32 = i => (bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16 | bytes[i + 3] << 24) >>> 0;
  let i = 12, rate = 0;
  // Real files have a few parts. Give up on one that is made of tiny ones.
  for (let n = 0; n < 10000 && i + 8 <= bytes.length; n++) {
    const name = u32(i), size = u32(i + 4);
    if (name === 0x20746d66 && i + 20 <= bytes.length) rate = u32(i + 16); // 'fmt '
    if (name === 0x61746164) return rate ? Math.min(size, (total || bytes.length) - i - 8) / rate : NaN;
    i += 8 + size + (size & 1);
  }
  return total && i + 8 > bytes.length ? null : NaN;
};
const oggLength = (bytes, total) => {
  if (total) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = i => (bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16 | bytes[i + 3] << 24) >>> 0;
  let rate = 0, skip = 0, end = 0, serial = -1;
  for (let i = 0; i + 27 <= bytes.length && u32(i) === 0x5367674f;) {
    const parts = bytes[i + 26];
    let size = 27 + parts;
    if (i + size > bytes.length) break;
    const at = i + size, first = bytes[i + 5] & 2;
    // Streams begin before anything else, so without a known one here there
    // is nothing to play.
    if (!first && !rate) break;
    const from = u32(i + 14);
    for (let k = 0; k < parts; k++) size += bytes[i + 27 + k];
    if (first && at + 16 <= bytes.length) {
      if (ascii(bytes, at, 8) === 'OpusHead') { rate = 48000; skip = view.getUint16(at + 10, true); serial = from; }
      else if (ascii(bytes, at + 1, 6) === 'vorbis') { rate = view.getUint32(at + 12, true); serial = from; }
      else if (ascii(bytes, at + 1, 4) === 'FLAC' && at + 40 <= bytes.length) { rate = view.getUint32(at + 27) >>> 12; serial = from; }
    } else if (from === serial) {
      const granule = u32(i + 10) * 4294967296 + u32(i + 6);
      if (granule < 2 ** 53) end = Math.max(end, granule);
    }
    i += size;
  }
  return rate ? Math.max(0, end - skip) / rate : NaN;
};
const flacLength = bytes => {
  if (bytes.length < 26) return NaN;
  const rate = bytes[18] << 12 | bytes[19] << 4 | bytes[20] >> 4;
  const n = (bytes[21] & 15) * 4294967296 + (bytes[22] << 24 | bytes[23] << 16 | bytes[24] << 8 | bytes[25]) / 1 + ((bytes[22] & 128) ? 4294967296 : 0);
  return rate && n ? n / rate : NaN;
};
// Raw AAC: frames of 1024 samples, each saying how long it is.
const adtsLength = bytes => {
  const hz = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350][bytes[2] >> 2 & 15];
  let n = 0;
  for (let i = 0; i + 7 <= bytes.length && bytes[i] === 255 && (bytes[i + 1] & 0xf6) === 0xf0; n++) {
    const size = (bytes[i + 3] & 3) << 11 | bytes[i + 4] << 3 | bytes[i + 5] >> 5;
    if (size < 7) return NaN;
    i += size;
  }
  return hz && n ? n * 1024 / hz : NaN;
};
const mp4Sound = bytes => {
  const { file, boxes, box, u32, check } = mediaBoxes(bytes);
  const mdia = boxes(box(file, 'moov'), 'trak').map(t => box(t, 'mdia')).find(m => u32(box(m, 'hdlr', 12).at + 8) === 0x736f756e);
  check(mdia);
  const head = box(mdia, 'mdhd', 20), long = bytes[head.at] === 1;
  return long ? (u32(head.at + 24) * 4294967296 + u32(head.at + 28)) / u32(head.at + 20) : u32(head.at + 16) / u32(head.at + 12);
};
// What the first bytes of a file say it is.
const mediaKind = bytes => {
  if (bytes.length < 12) return '';
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm';
  const four = ascii(bytes, 0, 4);
  if (four === 'OggS') return 'ogg';
  if (four === 'fLaC') return 'flac';
  if (four === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return 'wave';
  if (ascii(bytes, 4, 4) === 'ftyp') return 'mp4';
  if (four.startsWith('ID3') || mp3Frame(bytes, 0)) return 'mp3';
  if (bytes[0] === 255 && (bytes[1] & 0xf6) === 0xf0) return 'adts';
  return '';
};
// The movie or the sound in a file, or null while more of it is needed.
// `pictures` says whether its pictures are wanted. Throws for others.
const openMedia = (bytes, total, pictures) => {
  const kind = mediaKind(bytes);
  if (kind === 'webm' || kind === 'mp4') {
    if (total) return null;
    if (pictures) {
      try { return kind === 'webm' ? videoWebM(bytes) : videoMP4(bytes); }
      catch (e) { if (hasPictures(bytes, kind)) throw e; }
    }
    return soundOf(kind === 'webm' ? webmSound(bytes) : mp4Sound(bytes));
  }
  const length = kind === 'wave' ? waveLength(bytes, total) : kind === 'mp3' ? mp3Length(bytes, total) : kind === 'ogg' ? oggLength(bytes, total) :
    kind === '' ? NaN : total ? null : kind === 'flac' ? flacLength(bytes) : adtsLength(bytes);
  return length === null ? null : soundOf(length);
};
const soundOf = duration => {
  if (!(duration >= 0 && duration < Infinity)) throw new TypeError('Invalid or unsupported sound');
  return { w: 0, h: 0, times: null, duration };
};
const hasPictures = (bytes, kind) => {
  if (kind === 'webm') return webmTracks(bytes).types.includes(1);
  const { file, boxes, box, u32 } = mediaBoxes(bytes);
  return boxes(box(file, 'moov'), 'trak').some(t => u32(box(box(t, 'mdia'), 'hdlr', 12).at + 8) === 0x76696465);
};
// The same of the start of a file. It has them unless it says that it doesn't.
const mayHavePictures = bytes => {
  const kind = mediaKind(bytes);
  if (kind !== 'webm') return kind === 'mp4';
  try { return hasPictures(bytes, kind); } catch { return true; }
};
const webmSound = bytes => {
  const { types, duration } = webmTracks(bytes);
  if (!types.includes(2)) throw new TypeError('No sound in this file');
  return duration;
};
