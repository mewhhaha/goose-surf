// Snapshot files store the source fingerprint and seal before the blob.
// All offsets used by the VM are relative to the blob's magic bytes.
import ks_linux;
import ks_assets;
import binary;

var ks_prelude_keys: u8[64] = [0; 64];
var ks_prelude_blob: u8[>..] = [];
var ks_prelude_loaded: bool = false;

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
    let size = ks_prelude_blob.len - 64;
    ks_prelude_blob[..size].move_from(ks_prelude_blob[64..]);
    ks_prelude_blob.resize(size);
    ks_prelude_loaded = true;
}

fn ks_prelude_size() -> i64 { return ks_prelude_blob.len; }

fn ks_prelude_digest(dst: u8[:]) {
    if dst.len == 64 { dst.copy_from(ks_prelude_keys[..]); }
}

fn ks_prelude_slice(off: i64, dst: u8[:]) {
    if off < 0 || off > ks_prelude_blob.len - dst.len { return; }
    dst.copy_from(ks_prelude_blob[off..off + dst.len]);
}

fn ks_prelude_release(off: i64, len: i64) {
    // A partial release after loading the program must keep the heap section.
    if off < 0 || (off == 0 && len >= ks_prelude_blob.len) {
        if ks_prelude_blob.len >= 4096 { let _ = ks_linux::ksl_discard(ks_prelude_blob[..]); }
        ks_prelude_blob = [];
        ks_prelude_loaded = false;
    }
}

fn ks_prelude_expand(off: i64, size: i64, dst: u8[:]) -> i64 {
    if off < 0 || size <= 0 || size > ks_prelude_blob.len - off || dst.len == 0 { return 0; }
    if asset_block(ks_prelude_blob[off..off + size], dst) { return 1; }
    return 0;
}

// Decode exactly dst.len pack224 words, leaving any wide operands unread.
fn ks_prelude_words(src: const u8[:], dst: u16[:]) -> i64 {
    if src.len < dst.len || dst.len == 0 { return -1; }
    var p: i64 = 0;
    for i in dst.len {
        if p == src.len { return -1; }
        let b: u16 = src[p];
        p += 1;
        if b == 255 {
            if src.len - p < 2 { return -1; }
            dst[i] = binary::u16le(src, p);
            p += 2;
        } else if b >= 224 {
            if p == src.len { return -1; }
            dst[i] = 224 + ((b - 224) << 8) + src[p];
            p += 1;
        } else {
            dst[i] = b;
        }
    }
    return p;
}
