// Browser policies for the incremental pure-Goose codecs.
namespace ks_codecs;

import std;
import slot_pool;
import ks_linux;
import codecs.decode;
import codecs.br.reader;
import codecs.br_decode;
import codecs.brotli;
import codecs.zr.blocks;
import codecs.zs_read;

const WINDOW_TOO_BIG: i64 = codecs::WINDOW_TOO_BIG;
const WINDOW_LOG_MAX: i64 = 23;

// HTTP keeps the bytes emitted before EOF even on a short final block.
// Brotli ends after one stream. Zstd continues through successive frames.
fn http_read<T>(reader: T&, input: const u8[:], out: u8[>..]&) -> i64 {
    var buf: u8[65536] = [0; 65536];
    var at = 0;
    loop {
        let used, made, rc = codecs::decode(reader, input[at..], buf[..]);
        if rc < 0 && rc != codecs::TRAILING { return rc; }
        out.append(buf[..made]);
        if rc != codecs::DRAIN { return 0; }
        at += used;
    }
}

fn http_br(input: const u8[:], out: u8[>..]&, limit: i64) -> i64 {
    var reader = brread::Reader { wire_left: input.len, room: limit, .. };
    defer { brread::release(reader); }
    return http_read(reader, input, out);
}

fn http_zstd(input: const u8[:], out: u8[>..]&, limit: i64) -> i64 {
    var reader = zsread::Reader {
        wire_left: input.len, room: limit,
        max_window: 1 << WINDOW_LOG_MAX, max_frames: codecs::ZS_MAX_FRAMES, ..
    };
    return http_read(reader, input, out);
}

// Decode one Zstd frame directly into a pre-sized destination buffer and
// discard temporary decoder scratch pages so startup/font loads leave zero
// lingering dirty pages.
fn zstd_into(input: const u8[:], dst: u8[:]) -> bool {
    var reader = zsread::Reader {
        wire_left: input.len, room: dst.len,
        max_window: 1 << WINDOW_LOG_MAX, max_frames: 1, ..
    };
    let ok = zsread::decode_direct(reader, input, dst);
    if reader.lit.len >= 4096 { let _ = ks_linux::ksl_discard(reader.lit[..]); }
    return ok;
}

// WOFF2 has an exact decoded size. At the boundary the reader can still
// need one more call to consume the end marker and validate padding.
fn font_br(input: const u8[:], output: u8[:]) -> i64 {
    var reader = brread::Reader { wire_left: input.len, room: output.len, .. };
    defer { brread::release(reader); }
    let used, made, rc = codecs::decode(reader, input, output);
    if made != output.len { return 0; }
    if rc == codecs::END { return 1; }
    if rc != codecs::DRAIN { return 0; }
    var probe: u8[1] = [0];
    let _, extra, end = codecs::decode(reader, input[used..], probe[..]);
    if end == codecs::END && extra == 0 { return 1; }
    return 0;
}

// ks_codec owns one 1-based handle until close, cancellation or error.
var readers: slot_pool<brread::Reader> = slot_pool<brread::Reader> {};
var writers: slot_pool<codecs::Brotli> = slot_pool<codecs::Brotli> {};

fn close(handle: i64, decode: bool) {
    if handle == 0 { return; }
    if decode {
        brread::release(readers.items[handle - 1]);
        free(readers, handle - 1);
    } else {
        free(writers, handle - 1);
    }
}

// state holds handle, direction, final, consumed and produced. Return 0
// for more input, 1 for end and 2 to resume with a fresh output buffer.
fn step(state: i64[:], input: const u8[:], output: u8[:]) -> i64 {
    if state[1] != 0 {
        if state[0] == 0 {
            state[0] = 1 + alloc_index(readers, brread::Reader {
                wire_left: 9223372036854775807, room: 600000000, ..
            });
        }
        let used, made, rc = codecs::decode(readers.items[state[0] - 1], input, output);
        state[3] = used;
        state[4] = made;
        if rc == codecs::DRAIN { return 2; }
        if rc == codecs::END { return 1; }
        return rc;
    }

    // One 32 KiB block plus framing fits the caller's 64 KiB buffer.
    if state[0] == 0 { state[0] = 1 + alloc_index(writers, codecs::Brotli {}); }
    let writer .= writers.items[state[0] - 1];
    let n = min(codecs::BLOCK, input.len);
    var buf: u8[>..] = [];
    if codecs::push(writer, input[..n], buf) < 0 { return -1; }
    let final = state[2] != 0 && n == input.len;
    if final {
        if codecs::finish(writer, buf) < 0 { return -1; }
    } else if n == input.len && codecs::flush(writer, buf) < 0 { return -1; }
    if buf.len > output.len { return -1; }
    output[..buf.len].move_from(buf[..]);
    state[3] = n;
    state[4] = buf.len;
    if n < input.len { return 2; }
    if final { return 1; }
    return 0;
}
