// Modified from SorinS/goose-compress (Apache-2.0), see THIRD_PARTY.md.
// Reduced to bit reversal for the Brotli prefix tables.
namespace codecdf;

fn make_rev8() -> u8[256] {
    var t: u8[256] = [0; 256];
    for i in 256 {
        var r: i64 = 0;
        var c = i;
        for _ in 8 {
            r = (r << 1) | (c & 1);
            c >>= 1;
        }
        t[i] = r as! u8;
    }
    return t;
}

let REV8: u8[256] = make_rev8();

inline fn reverse_bits(code: i64, len: i64) -> i64 {
    let rev16 = ((REV8[(code & 0xff) as! u8] as i64) << 8) | (REV8[((code >> 8) & 0xff) as! u8] as i64);
    return rev16 >> (16 - len);
}
