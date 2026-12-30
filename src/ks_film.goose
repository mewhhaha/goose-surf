// The plain part of reading WebM films (src/web/3-m-video.js): the blocks of a
// cluster one after another. A film has tens of thousands of them. Whatever is
// unusual or damaged is left to the page's script, which knows all the rules.
import es_vm;
import es_typed;
import ks_audio;

// What `filmBlocks` works on, in a Float64Array the script keeps.
let FILM_AT = 0;       // the next element
let FILM_END = 1;      // where the cluster ends
let FILM_BASE = 2;     // the cluster's time, or -1 before it is known
let FILM_TRACK = 3;    // the track with the pictures, or -1 to look for the last time only
let FILM_COUNT = 4;    // pictures so far
let FILM_LEFT = 5;     // elements that may still come
let FILM_SECONDS = 6;  // how long a unit of time is
let FILM_LENGTH = 7;   // the film's length in seconds
let FILM_LATEST = 8;   // the last time of a block of any track, in units
let FILM_STATE = 9;
let FILM_ROW = 4;      // for each picture: time (NaN when never shown), key, start, end

let FILM_MOST = 9007199254740991; // the largest safe integer

// A whole number from `least` to `most`, or -2.
fn film_whole(x: f64, least: i64, most: i64) -> i64 {
    if !(x >= least as! f64 && x <= most as! f64) { return -2; }
    return x as! i64;
}
// The number at `at` that says its own length, and where it ends. An id keeps
// the bit that marks the length. -1 for one the script has to look at.
fn film_vint(bytes: const u8[:], at: i64, end: i64, is_id: bool) -> i64, i64 {
    if at >= end { return -1, at; }
    let first = bytes[at] as i64;
    if first == 0 { return -1, at; }
    var bit = 128; var n = 1;
    while (first & bit) == 0 { bit >>= 1; n += 1; }
    if (is_id && n > 4) || at + n > end { return -1, at; }
    var value = if is_id { first } else { first & (bit - 1) };
    for i in 1..n { value = (value << 8) | (bytes[at + i] as i64); }
    if !is_id && value == (1 << (7 * n)) - 1 { return -1, at; } // unknown
    return value, at + n;
}

fn native_film(es: Es&, id: i64, ab: i64, argc: i64) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    let a2 = arg(es, ab, argc, 2);
    if id == 2409 { // filmBlocks(bytes, state, table): stops before what isn't plain
        let from = samples_at(es, a0, TK_U8, 0);
        let state = samples_at(es, a1, TK_F64, FILM_STATE);
        let table = samples_at(es, a2, TK_F64, 0);
        if from < 0 || state < 0 || table < 0 { return v_undef(), throw_type(es, "Not a film"); }
        let length = samples_len(es, a0); let room = samples_len(es, a2) / FILM_ROW;
        let end = film_whole(f64_at(es, state, FILM_END), 0, length);
        var at = film_whole(f64_at(es, state, FILM_AT), 0, length);
        var base = film_whole(f64_at(es, state, FILM_BASE), -1, FILM_MOST);
        let track = film_whole(f64_at(es, state, FILM_TRACK), -1, FILM_MOST);
        var count = film_whole(f64_at(es, state, FILM_COUNT), 0, room);
        var left = film_whole(f64_at(es, state, FILM_LEFT), 0, FILM_MOST);
        let seconds = f64_at(es, state, FILM_SECONDS); let ends = f64_at(es, state, FILM_LENGTH);
        var latest = f64_at(es, state, FILM_LATEST);
        if end < 0 || at < 0 || base < -1 || track < -1 || count < 0 || left < 0 { return v_undef(), throw_type(es, "Not a film"); }
        while at < end && left > 0 {
            let name, q = film_vint(es.bytes[from..from + length], at, end, true);
            if name < 0 { break; }
            let size, start = film_vint(es.bytes[from..from + length], q, end, false);
            if size < 0 || size > end - start { break; }
            let stop = start + size;
            if name == 0xa0 || name == 0xa3 && base < 0 { break; }
            if name == 0xe7 && base < 0 {
                if size > 8 { break; }
                var time = 0;
                for i in start..stop { if time > FILM_MOST { break; } time = time * 256 + (es.bytes[from + i] as i64); }
                if time > FILM_MOST { break; }
                base = time;
            } else if name == 0xa3 {
                let number, p = film_vint(es.bytes[from..from + length], start, stop, false);
                if number < 0 { break; }
                if track < 0 || number == track {
                    if p + 3 > stop { break; }
                    var after = ((es.bytes[from + p] as i64) << 8) | (es.bytes[from + p + 1] as i64);
                    if after >= 32768 { after -= 65536; }
                    if track < 0 { latest = max(latest, (base + after) as! f64); }
                    else {
                        let flags = es.bytes[from + p + 2] as i64;
                        let data = p + 3;
                        let time = ((base + after) as! f64) * seconds;
                        if data >= stop || stop - data > 4194304 || (flags & 6) != 0 || !(time >= 0.0 && time <= ends) || count >= room { break; }
                        let row = count * FILM_ROW;
                        f64_to(es, table, row, if (flags & 8) != 0 { 0.0 / 0.0 } else { time });
                        f64_to(es, table, row + 1, if (flags & 128) != 0 { 1.0 } else { 0.0 });
                        f64_to(es, table, row + 2, data as! f64);
                        f64_to(es, table, row + 3, stop as! f64);
                        count += 1;
                    }
                }
            }
            at = stop;
            left -= 1;
        }
        f64_to(es, state, FILM_AT, at as! f64);
        f64_to(es, state, FILM_BASE, base as! f64);
        f64_to(es, state, FILM_COUNT, count as! f64);
        f64_to(es, state, FILM_LEFT, left as! f64);
        f64_to(es, state, FILM_LATEST, latest);
        return v_undef(), true;
    }
    // filmTimes(table, times, places, keys): fills these for as many pictures as
    // `times` has room for. False when they aren't stored in the order they are shown in.
    let a3 = arg(es, ab, argc, 3);
    let times = samples_at(es, a1, TK_F64, 0);
    let n = samples_len(es, a1);
    let table = samples_at(es, a0, TK_F64, if n < 0 { -1 } else { n * FILM_ROW });
    let places = samples_at(es, a2, TK_I32, n);
    let keys = samples_at(es, a3, TK_U8, n);
    if times < 0 || table < 0 || places < 0 || keys < 0 { return v_undef(), throw_type(es, "Not a film"); }
    var before = -1.0; var ordered = true;
    for i in n {
        let time = f64_at(es, table, i * FILM_ROW);
        if !(time >= before) { ordered = false; } // also those that are never shown
        before = time;
        f64_to(es, times, i, time);
        typed_store(es.bytes[..], places + i * 4, TK_I32, i as! f64);
        es.bytes[keys + i] = if f64_at(es, table, i * FILM_ROW + 1) != 0.0 { 1 } else { 0 };
    }
    return v_bool(ordered), true;
}
