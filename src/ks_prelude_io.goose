// Snapshot files store the source fingerprint and seal before the blob.
// All offsets used by the VM are relative to the blob's magic bytes.
import ks_linux;
import ks_assets;
import ks_codecs_bridge;
import codecs.zr.blocks;
import binary;

var ks_prelude_keys: u8[64] = [0; 64];
var ks_prelude_blob: u8[>..] = [];
var ks_prelude_loaded: bool = false;
var ks_prelude_zstd: zsread::Reader = zsread::Reader { wire_left: 0, room: 0, max_window: 8388608, max_frames: 1, .. };

fn ks_prelude_init(dir: const u8[:], filename: const u8[:]) {
    var path: u8[>..] = [];
    path.append(dir);
    if dir.len > 0 && dir[dir.len - 1] != '/' { path.push('/'); }
    path.append(filename);

    ks_prelude_blob.clear();
    if !ks_linux::read_file_raw(path[..], ks_prelude_blob) || ks_prelude_blob.len < 64 {
        ks_prelude_keys = [0; 64];
        ks_prelude_blob = [];
        ks_prelude_loaded = false;
        return;
    }
    ks_prelude_keys[..].copy_from(ks_prelude_blob[..64]);
    ks_prelude_loaded = true;
}

fn ks_prelude_size() -> i64 {
    if !ks_prelude_loaded || ks_prelude_blob.len < 64 { return 0; }
    return ks_prelude_blob.len - 64;
}

fn ks_prelude_digest(dst: u8[:]) {
    if dst.len == 64 { dst.copy_from(ks_prelude_keys[..]); }
}

fn ks_prelude_slice(off: i64, dst: u8[:]) {
    let n = ks_prelude_size();
    if off < 0 || off > n - dst.len { return; }
    dst.copy_from(ks_prelude_blob[64 + off..64 + off + dst.len]);
}

fn ks_prelude_release(off: i64, len: i64) {
    // A partial release after loading the program must keep the heap section.
    if off < 0 || (off == 0 && len >= ks_prelude_size()) {
        if ks_prelude_blob.len >= 4096 { let _ = ks_linux::ksl_discard(ks_prelude_blob[..]); }
        ks_prelude_blob = [];
        ks_prelude_loaded = false;
        if ks_prelude_zstd.lit.len >= 4096 { let _ = ks_linux::ksl_discard(ks_prelude_zstd.lit[..]); }
        ks_prelude_zstd.lit = [];
    }
}

fn ks_prelude_expand(off: i64, size: i64, dst: u8[:]) -> i64 {
    let n = ks_prelude_size();
    if off < 0 || size <= 0 || size > n - off || dst.len == 0 { return 0; }
    let start = 64 + off;
    let payload = ks_prelude_blob[start..start + size];
    if size >= 4 && binary::u32le(payload, 0) == 0xfd2fb528 {
        ks_prelude_zstd.wire_left = payload.len;
        ks_prelude_zstd.room = dst.len;
        if zsread::decode_direct(ks_prelude_zstd, payload, dst) { return 1; }
        return 0;
    }
    if asset_block(payload, dst) { return 1; }
    return 0;
}

// Decode exactly dst.len pack224 words, leaving any wide operands unread.
fn ks_prelude_words(src: const u8[:], dst: u16[:]) -> i64 {
    let slen = src.len;
    let dlen = dst.len;
    if slen < dlen || dlen == 0 { return -1; }
    var p: i64 = 0;
    var i: i64 = 0;
    // Fast loop while at least 3 bytes remain so inner bounds checks drop out.
    let safe_end = slen - 3;
    while i < dlen && p <= safe_end {
        let b: u16 = src[p];
        p += 1;
        if b < 224 {
            dst[i] = b;
        } else if b < 255 {
            dst[i] = 224 + ((b - 224) << 8) + (src[p] as u16);
            p += 1;
        } else {
            dst[i] = binary::u16le(src, p);
            p += 2;
        }
        i += 1;
    }
    while i < dlen {
        if p == slen { return -1; }
        let b: u16 = src[p];
        p += 1;
        if b == 255 {
            if slen - p < 2 { return -1; }
            dst[i] = binary::u16le(src, p);
            p += 2;
        } else if b >= 224 {
            if p == slen { return -1; }
            dst[i] = 224 + ((b - 224) << 8) + (src[p] as u16);
            p += 1;
        } else {
            dst[i] = b;
        }
        i += 1;
    }
    return p;
}
