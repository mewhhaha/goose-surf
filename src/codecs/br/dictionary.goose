namespace brread;

// RFC 7932 sections 7 and 8. Google Brotli static dictionary and tables,
// MIT. See ../THIRD_PARTY.md for provenance.
import std;
import codecs.zr.blocks;

const WORDS_ZST: const u8[:] = embed_file("dictionary.bin.zst");
const WORDS_LEN: i64 = 122784;
var words_cache: u8[>..] = [];
const DATA: const u8[:] = embed_file("tables.bin");
let SIZES: i64[25] = [0,0,0,0,10,10,11,11,10,10,10,10,10,9,9,8,7,7,8,7,7,6,6,5,5];
let OFFSETS: i64[25] = [0,0,0,0,0,4096,9216,21504,35840,44032,53248,63488,74752,87040,
    93696,100864,104704,106752,108928,113536,115968,118528,119872,121280,122016];

fn load_words() -> const u8[:] {
    if words_cache.len == 0 {
        var tmp: u8[>..] = [];
        tmp.resize(WORDS_LEN, 0);
        var reader = zsread::Reader { wire_left: WORDS_ZST.len, room: WORDS_LEN, max_window: 8388608, max_frames: 1, .. };
        if zsread::decode_direct(reader, WORDS_ZST, tmp[..]) {
            words_cache.append(tmp[..]);
        }
    }
    return words_cache[..];
}

inline fn context(mode: i64, a: u8, b: u8) -> i64 {
    let start = 630+512*mode;
    return DATA[start+a] | DATA[start+256+b];
}

fn affix(id: i64, out: u8[..48]&) {
    let at = 363 + (DATA[580+id] as i64);
    out.append(DATA[at+1..at+1+DATA[at]]);
}

fn word(length: i64, index: i64, out: u8[..48]&) -> bool {
    if length < 4 || length > 24 || index < 0 { return false; }
    let bits = SIZES[length];
    let transform = index >> bits;
    if transform >= 121 { return false; }
    let base = OFFSETS[length]+(index & ((1 << bits)-1))*length;
    let op = DATA[3*transform+1] as i64;
    affix(DATA[3*transform],out);
    let begin = out.len;
    let skip = if op >= 12 { min(length,op-11) } else { 0 };
    let trim = if op <= 9 { min(length,op) } else { 0 };
    let w = load_words();
    if w.len < WORDS_LEN { return false; }
    out.append(w[base+skip..base+length-trim]);
    if op == 10 || op == 11 {
        var i = begin;
        while i < out.len {
            if out[i] < 192 {
                if out[i] >= 'a' && out[i] <= 'z' { out[i] ^= 32; }
                i += 1;
            } else if out[i] < 224 {
                if i+1 < out.len { out[i+1] ^= 32; }
                i += 2;
            } else {
                if i+2 < out.len { out[i+2] ^= 5; }
                i += 3;
            }
            if op == 10 { break; }
        }
    }
    affix(DATA[3*transform+2],out);
    return true;
}
