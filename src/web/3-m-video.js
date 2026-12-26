// Local, non-fragmented MP4 with AVC, VP9 or AV1. Keep one compressed copy and
// index samples by decode time. Reordered pictures are unsupported.
const mediaBoxes = bytes => {
  const view = new DataView(bytes.buffer);
  const u32 = at => view.getUint32(at), u16 = at => view.getUint16(at);
  const check = valid => { if (!valid) throw new TypeError('Invalid or unsupported MP4'); };
  const boxes = (parent, name, skip = 0) => {
    const found = [];
    let i = parent.at + skip;
    for (let count = 0; i < parent.end; count++) {
      check(count < 4096 && i + 8 <= parent.end);
      let size = u32(i), at = i + 8;
      if (size === 1) {
        check(at + 8 <= parent.end && u32(at) === 0);
        size = u32(at+4);
        at += 8;
      } else if (size === 0) size = parent.end-i;
      const end = i + size;
      check(end >= at && end <= parent.end);
      if (String.fromCharCode(bytes[i+4],bytes[i+5],bytes[i+6],bytes[i+7]) === name)
        found.push({at,end});
      i = end;
    }
    return found;
  };
  const box = (parent,name,min = 0,skip = 0) => {
    const b = boxes(parent,name,skip)[0];
    check(b && b.at + min <= b.end);
    return b;
  };
  const file = {at:0,end:bytes.length};
  return {file,boxes,box,u16,u32,check};
};
const videoMP4 = (bytes, picture = false) => {
  const {file,boxes,box,u16,u32,check} = mediaBoxes(bytes);
  const media = boxes(file,'mdat');
  check(media.length && media.length <= 64);
  const tracks = boxes(box(file,'moov'),'trak');
  const mdia = tracks.map(t => box(t,'mdia')).find(m => u32(box(m,'hdlr',12).at+8) === (picture ? 0x70696374 : 0x76696465));
  check(mdia);
  const mdhd = box(mdia,'mdhd',20);
  check(bytes[mdhd.at] === 0);
  const scale = u32(mdhd.at+12);
  const table = box(box(mdia,'minf'),'stbl');
  check(scale && !boxes(table,'ctts').length);
  const desc = box(table,'stsd',8);
  check(u32(desc.at+4) === 1);
  const name = String.fromCharCode(...bytes.subarray(desc.at+12,desc.at+16));
  const codec = name === 'vp09' ? 2 : name === 'av01' ? 4 : 0;
  check(codec ? $.videoCodec() & (1<<codec) : name === 'avc1');
  const sample = box(desc,name,78,8);
  const w = u16(sample.at+24), h = u16(sample.at+26);
  check(w && h && w <= 2048 && h <= 2048);
  const headers = [];
  let prefix = 0;
  if (codec) {
    const config = box(sample,codec === 2 ? 'vpcC' : 'av1C',4,78);
    if (codec === 4) check(bytes[config.at] === 0x81);
  } else {
    const config = box(sample,'avcC',7,78);
    check(bytes[config.at] === 1 && [66,77,100].includes(bytes[config.at+1]));
    prefix = 1 + (bytes[config.at+4] & 3);
    let pos = config.at+5;
    for (const mask of [31,255]) {
      check(pos < config.end);
      const count = bytes[pos++] & mask;
      check(count);
      for (let j = 0; j < count; j++) {
        const n = u16(pos);
        pos += 2;
        check(n && pos+n <= config.end);
        headers.push(bytes.subarray(pos,pos+n));
        pos += n;
      }
    }
  }

  const sz = box(table,'stsz',12);
  const fixed = u32(sz.at+4), count = u32(sz.at+8);
  check(count && count <= 36000 && (fixed || sz.at+12+4*count <= sz.end));
  const rows = (name, stride) => {
    const b = box(table,name,8), n = u32(b.at+4);
    check(n && n <= count && b.at+8+n*stride <= b.end);
    return Array.from({length:n},(_,i) => b.at+8+stride*i);
  };
  const offsets = new Uint32Array(count), sizes = new Uint32Array(count);
  const chunks = rows('stco',4), mapping = rows('stsc',12);
  let frame = 0, row = 0;
  check(u32(mapping[0]) === 1);
  for (let i = 0; i < chunks.length; i++) {
    if (row+1 < mapping.length && i+1 === u32(mapping[row+1])) row++;
    const n = u32(mapping[row]+4);
    check(n && frame+n <= count && u32(mapping[row]+8) === 1);
    let at = u32(chunks[i]);
    const data = media.find(b => b.at <= at && at < b.end);
    check(data);
    for (let j = 0; j < n; j++,frame++) {
      const size = fixed || u32(sz.at+12+4*frame);
      check(size > prefix && size <= 4194304 && at+size <= data.end);
      offsets[frame] = at;
      sizes[frame] = size;
      at += size;
    }
  }
  check(frame === count && row+1 === mapping.length);
  const times = new Float64Array(count);
  frame = 0;
  let ticks = 0;
  for (const at of rows('stts',8)) {
    const n = u32(at), dt = u32(at+4);
    check(n && dt && frame+n <= count);
    for (let i = 0; i < n; i++,ticks+=dt) times[frame++] = ticks/scale;
  }
  check(frame === count);
  const keys = new Uint8Array(count);
  if (!boxes(table,'stss').length) keys.fill(1);
  else for (const at of rows('stss',4)) {
    const n = u32(at);
    check(n && n <= count);
    keys[n-1] = 1;
  }
  check(keys[0]);

  // Convert the selected length-prefixed NAL units to Annex B. Supply
  // parameter sets on every restart, including after a backward seek.
  const packet = (i,restart) => {
    if (codec) return bytes.slice(offsets[i],offsets[i]+sizes[i]).buffer;
    const parts = restart ? headers.slice() : [];
    let at = offsets[i], end = at + sizes[i];
    while (at < end) {
      check(parts.length < 4096 && at+prefix <= end);
      let n = 0;
      for (let j = 0; j < prefix; j++) n = n*256 + bytes[at++];
      check(n && at+n <= end);
      parts.push(bytes.subarray(at,at+n));
      at += n;
    }
    const size = parts.reduce((n,p) => n+p.length+4,0);
    check(size <= 4194304);
    const data = new Uint8Array(size);
    at = 0;
    for (const part of parts) {
      data[at+3] = 1;
      data.set(part,at+4);
      at += 4+part.length;
    }
    return data.buffer;
  };
  return {w,h,times,keys,duration:ticks/scale,packet,codec};
};

// Seekable WebM with one visible picture per block. Keep offsets into
// the response, just as for MP4. Only descend into known containers.
const webmFile = bytes => {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const check = valid => { if (!valid) throw new TypeError('Invalid or unsupported WebM'); };
  let budget = 100000;
  // EBML IDs retain the leading length bit, sizes and track numbers do not.
  const vint = (at,end,id = false) => {
    check(at < end && bytes[at]);
    let bit = 128, n = 1;
    while (!(bytes[at] & bit)) { bit >>= 1; n++; }
    check((!id || n <= 4) && at+n <= end);
    let value = id ? bytes[at] : bytes[at] & (bit-1);
    for (let i=1;i<n;i++) value = value*256+bytes[at+i];
    check(id || (Number.isSafeInteger(value) && value !== 2**(7*n)-1));
    return [value,at+n];
  };
  const children = parent => {
    const list = [];
    for (let p = parent.at; p < parent.end;) {
      check(--budget >= 0);
      const [id,q] = vint(p,parent.end,true);
      const [size,at] = vint(q,parent.end);
      check(size <= parent.end-at);
      p = at+size;
      list.push({id,at,end:p});
    }
    return list;
  };
  const find = (list,id) => list.find(e => e.id === id);
  const field = (list,id) => { const el = find(list,id); check(el); return el; };
  const uint = el => {
    check(el.end > el.at && el.end-el.at <= 8);
    let n=0;
    for (let i=el.at;i<el.end;i++) n = n*256+bytes[i];
    check(Number.isSafeInteger(n));
    return n;
  };
  const label = el => {
    check(el.end-el.at <= 32);
    return String.fromCharCode(...bytes.subarray(el.at,el.end)).replace(/\0+$/,'');
  };
  const file = children({at:0,end:bytes.length});
  check(label(field(children(field(file,0x1a45dfa3)),0x4282)) === 'webm');
  const segment = children(field(file,0x18538067));
  const info = children(field(segment,0x1549a966));
  const scale = find(info,0x2ad7b1);
  const seconds = (scale ? uint(scale) : 1000000)/1e9;
  const length = field(info,0x4489);
  const n = length.end-length.at;
  check(n === 4 || n === 8);
  const duration = (n === 4 ? view.getFloat32(length.at) : view.getFloat64(length.at))*seconds;
  check(Number.isFinite(duration) && duration > 0);
  return {view,check,vint,children,find,field,uint,label,segment,seconds,duration,entries:children(field(segment,0x1654ae6b)).filter(e => e.id === 0xae).map(children)};
};
// The kinds of tracks in a file: 1 is a picture, 2 sound.
const webmTracks = bytes => {
  const {entries,uint,field,duration} = webmFile(bytes);
  return {types:entries.map(t => uint(field(t,0x83))),duration};
};
const videoWebM = bytes => {
  const {view,check,vint,children,find,field,uint,label,segment,seconds,duration,entries} = webmFile(bytes);
  let track, codec, w, h;
  for (const fields of entries) {
    if (uint(field(fields,0x83)) !== 1) continue;
    check(!track && !find(fields,0x6d80));
    track = uint(field(fields,0xd7));
    const name = label(field(fields,0x86));
    codec = name === 'V_VP8' ? 1 : name === 'V_VP9' ? 2 : 0;
    check(codec && ($.videoCodec() & (1<<codec)));
    const video = children(field(fields,0xe0));
    w = uint(field(video,0xb0));
    h = uint(field(video,0xba));
    check(w && h && w <= 2048 && h <= 2048);
  }
  check(track);
  const times = [], keys = [], offsets = [], ends = [];
  for (const cluster of segment) {
    if (cluster.id !== 0x1f43b675) continue;
    const blocks = children(cluster);
    const base = uint(field(blocks,0xe7));
    for (const item of blocks) {
      if (item.id !== 0xa3 && item.id !== 0xa0) continue;
      const group = item.id === 0xa0 ? children(item) : null;
      const block = group ? field(group,0xa1) : item;
      const [number,p] = vint(block.at,block.end);
      if (number !== track) continue;
      const start = p+3;
      check(start < block.end && block.end-start <= 4194304 && times.length < 36000);
      const flags = bytes[p+2];
      check(!(flags & 14)); // no invisible pictures or lacing
      const time = (base+view.getInt16(p))*seconds;
      check(time >= 0 && time < duration && (!times.length || time > times[times.length-1]));
      times.push(time);
      keys.push(group ? !find(group,0xfb) : !!(flags & 128));
      offsets.push(start);
      ends.push(block.end);
    }
  }
  check(keys[0]);
  return {w,h,times,keys,duration,codec,packet:i => bytes.slice(offsets[i],ends[i]).buffer};
};

const MOVIE = $.symbol('media state');
const videoCanPlay = type => {
  const mime = parseMime(type);
  if (!mime || !$.video()) return '';
  const codecs = mime.params.get('codecs');
  if (mime.essence === 'video/webm') {
    const mask = $.videoCodec();
    if (!codecs) return mask & 6 ? 'maybe' : '';
    const name = codecs.trim();
    if ((name === 'vp8' || name === 'vp8.0') && (mask & 2)) return 'probably';
    if ((name === 'vp9' || name === 'vp9.0') && (mask & 4)) return 'probably';
    return '';
  }
  if (mime.essence !== 'video/mp4') return '';
  if (!codecs) return 'maybe';
  const label = codecs.trim();
  if (/^avc1\.(?:42|4[dD]|64)[0-9a-fA-F]{4}$/.test(label)) return 'probably';
  if (/^vp09\.00\.\d{2}\.08$/.test(label) && ($.videoCodec() & 4)) return 'probably';
  if (/^av01\.[01]\.\d{2}M\.08$/.test(label) && ($.videoCodec() & 16)) return 'probably';
  return '';
};
