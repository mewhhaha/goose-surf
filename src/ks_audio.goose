// The inner loops of Web Audio (src/web/4-webaudio.js), which decides what to
// play. Each of these does the same arithmetic in the same order as the
// standard's words for one sample, in double precision, and rounds what it
// stores. Samples are Float32Arrays; spectra and what filters remember, doubles.
import es_vm;
import es_typed;
import es_math;
import binary;

// Where the numbers of a typed array of this kind start in es.bytes, or -1
// when it is something else or has fewer than `least` of them.
fn samples_at(es: const Es&, v: Val, kind: i64, least: i64) -> i64 {
    if v.k != VK_OBJ || es.objs[v.r].cls != OC_HOST || least < 0 { return -1; }
    let at, n, own, _size = typed_span(es, v.r);
    return if own == kind && n >= least { at } else { -1 };
}
fn samples_len(es: const Es&, v: Val) -> i64 {
    if v.k != VK_OBJ || es.objs[v.r].cls != OC_HOST { return -1; }
    let _at, n, _kind, _size = typed_span(es, v.r);
    return n;
}
// A count of samples, or -1.
fn sample_count(v: Val) -> i64 {
    return if v.k == VK_NUM && v.n >= 0.0 && v.n <= 4294967296.0 { v.n as! i64 } else { -1 };
}
fn f32_at(es: const Es&, at: i64, i: i64) -> f64 { return typed_load(es.bytes[..], at + i * 4, TK_F32); }
fn f64_at(es: const Es&, at: i64, i: i64) -> f64 { return typed_load(es.bytes[..], at + i * 8, TK_F64); }
fn f32_to(es: Es&, at: i64, i: i64, x: f64) { typed_store(es.bytes[..], at + i * 4, TK_F32, x); }
fn f64_to(es: Es&, at: i64, i: i64, x: f64) { typed_store(es.bytes[..], at + i * 8, TK_F64, x); }
// A parameter: one number for all samples, or an array with one for each.
fn span_at(es: const Es&, v: Val, least: i64) -> i64, bool {
    if v.k == VK_NUM { return -1, true; }
    let at = samples_at(es, v, TK_F32, least);
    return at, at >= 0;
}
fn wave_at(kind: i64, p: f64) -> f64 {
    if kind == 0 { return m_sin(2.0 * 3.141592653589793 * p); }
    if kind == 1 { return if p < 0.5 { 1.0 } else { -1.0 }; }
    if kind == 2 { return if p < 0.5 { 2.0 * p } else { 2.0 * p - 2.0 }; }
    return if p < 0.25 { 4.0 * p } else if p < 0.75 { 2.0 - 4.0 * p } else { 4.0 * p - 4.0 };
}
fn not_samples(es: Es&) -> Val, bool { return v_undef(), throw_type(es, "Not the samples asked for"); }

fn native_audio(es: Es&, id: i64, ab: i64, argc: i64) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    let a2 = arg(es, ab, argc, 2);
    let a3 = arg(es, ab, argc, 3);
    if id == 2401 { // audioMix(to, from, factor, n): adds one to the other
        let n = sample_count(a3);
        let to = samples_at(es, a0, TK_F32, n); let from = samples_at(es, a1, TK_F32, n);
        if to < 0 || from < 0 || a2.k != VK_NUM { return not_samples(es); }
        for i in n { f32_to(es, to, i, f32_at(es, to, i) + f32_at(es, from, i) * a2.n); }
        return v_undef(), true;
    }
    if id == 2402 { // audioScale(samples, factor or one for each, n)
        let n = sample_count(a2);
        let to = samples_at(es, a0, TK_F32, n);
        let by, good = span_at(es, a1, n);
        if to < 0 || !good { return not_samples(es); }
        if by < 0 { for i in n { f32_to(es, to, i, f32_at(es, to, i) * a1.n); } }
        else { for i in n { f32_to(es, to, i, f32_at(es, to, i) * f32_at(es, by, i)); } }
        return v_undef(), true;
    }
    if id == 2403 { // audioWave(out, first, end, phase, frequency, detune, rate, kind): the phase after it
        let first = sample_count(a1); let end = sample_count(a2);
        let out = samples_at(es, a0, TK_F32, end);
        let a4 = arg(es, ab, argc, 4); let a5 = arg(es, ab, argc, 5);
        let rate = arg(es, ab, argc, 6); let kind = sample_count(arg(es, ab, argc, 7));
        let often, good = span_at(es, a4, end);
        let tuned, fine = span_at(es, a5, end);
        if out < 0 || first < 0 || a3.k != VK_NUM || !good || !fine || rate.k != VK_NUM || kind < 0 || kind > 3 { return not_samples(es); }
        var phase = a3.n;
        var last = 0.0; var factor = 1.0; // of the detune before
        for i in first..end {
            f32_to(es, out, i, wave_at(kind, phase));
            let cents = if tuned < 0 { a5.n } else { f32_at(es, tuned, i) };
            if cents != last { factor = if cents == cents { js_pow(2.0, cents / 1200.0) } else { 1.0 }; last = cents; }
            let hertz = if often < 0 { a4.n } else { f32_at(es, often, i) };
            var p = phase + hertz * factor / rate.n;
            p -= floor(p);
            phase = if p > 1.0 - 0.000000001 { 0.0 } else { p };
        }
        return v_num(phase), true;
    }
    if id == 2404 { // audioHarmonics(real, imaginary, phase): the value of a periodic wave
        let n = samples_len(es, a0);
        let re = samples_at(es, a0, TK_F64, n); let im = samples_at(es, a1, TK_F64, n);
        if re < 0 || im < 0 || a2.k != VK_NUM { return not_samples(es); }
        var v = 0.0;
        for k in 1..n {
            let a = 2.0 * 3.141592653589793 * (k as! f64) * a2.n;
            v += f64_at(es, re, k) * m_cos(a) + f64_at(es, im, k) * m_sin(a);
        }
        return v_num(v), true;
    }
    if id == 2405 { // audioFilter(samples, memory, steps, n): steps has b0, b1, b2, a1 and a2 once or for each sample
        let n = sample_count(a3);
        let to = samples_at(es, a0, TK_F32, n); let kept = samples_at(es, a1, TK_F64, 4);
        let each = samples_len(es, a2) != 5;
        let steps = samples_at(es, a2, TK_F64, if each { n * 5 } else { 5 });
        if to < 0 || kept < 0 || steps < 0 { return not_samples(es); }
        var x1 = f64_at(es, kept, 0); var x2 = f64_at(es, kept, 1); var y1 = f64_at(es, kept, 2); var y2 = f64_at(es, kept, 3);
        var b0 = 0.0; var b1 = 0.0; var b2 = 0.0; var c1 = 0.0; var c2 = 0.0;
        for i in n {
            if each || i == 0 {
                let at = if each { i * 5 } else { 0 };
                b0 = f64_at(es, steps, at); b1 = f64_at(es, steps, at + 1); b2 = f64_at(es, steps, at + 2);
                c1 = f64_at(es, steps, at + 3); c2 = f64_at(es, steps, at + 4);
            }
            let x = f32_at(es, to, i);
            let y = b0 * x + b1 * x1 + b2 * x2 - c1 * y1 - c2 * y2;
            x2 = x1; x1 = x; y2 = y1; y1 = y;
            f32_to(es, to, i, y);
        }
        f64_to(es, kept, 0, x1); f64_to(es, kept, 1, x2); f64_to(es, kept, 2, y1); f64_to(es, kept, 3, y2);
        return v_undef(), true;
    }
    if id == 2406 { // audioPlay(out, data, first, end, head, step, from, to, limit, loop): whether the sound ended
        // `head` has the position in the data and how much was played, and
        // moves on. A loop goes from `from` to `to`.
        let first = sample_count(a2); let end = sample_count(a3);
        let out = samples_at(es, a0, TK_F32, end);
        let count = samples_len(es, a1);
        let data = samples_at(es, a1, TK_F32, count);
        let head = samples_at(es, arg(es, ab, argc, 4), TK_F64, 2);
        var by: f64[4] = [0.0; 4];
        for i in 4 { let v = arg(es, ab, argc, 5 + i); if v.k != VK_NUM { return not_samples(es); } by[i] = v.n; }
        if out < 0 || data < 0 || first < 0 || head < 0 { return not_samples(es); }
        let step = by[0]; let from = by[1]; let to = by[2]; let limit = by[3];
        let loops = truthy(es, arg(es, ab, argc, 9));
        let length = count as! f64;
        var position = f64_at(es, head, 0); var played = f64_at(es, head, 1);
        var done = false;
        for i in first..end {
            var p = position;
            if loops && to > from {
                if step >= 0.0 && p >= to { p = from + fmod(p - from, to - from); }
                else if step < 0.0 && p < from { p = to - fmod(from - p, to - from); }
                position = p;
            }
            if (p >= length || p < 0.0 || played >= limit - 0.0000001) && !(p == length && step < 0.0) { done = true; break; }
            var k = floor(p + 0.0000001); var x = p - k;
            if x < 0.0000001 { x = 0.0; }
            if k >= length { k = length - 1.0; x = 0.0; }
            var next = k + 1.0;
            if loops && next >= to { next = floor(from); } else if next >= length { next = k; }
            let a = play_at(es, data, count, k);
            f32_to(es, out, i, if x > 0.0 { a + (play_at(es, data, count, next) - a) * x } else { a });
            position = p + step;
            played += abs_f(step);
        }
        f64_to(es, head, 0, position); f64_to(es, head, 1, played);
        return v_bool(done), true;
    }
    if id == 2407 { // audioTurn(real, imaginary, cosines, sines, back): a Fourier transform, see transform
        let size = samples_len(es, a0);
        let re = samples_at(es, a0, TK_F64, size); let im = samples_at(es, a1, TK_F64, size);
        let cos = samples_at(es, a2, TK_F64, size / 2); let sin = samples_at(es, a3, TK_F64, size / 2);
        if re < 0 || im < 0 || cos < 0 || sin < 0 || size == 0 || (size & (size - 1)) != 0 { return not_samples(es); }
        turn_all(es, re, im, cos, sin, size, truthy(es, arg(es, ab, argc, 4)));
        return v_undef(), true;
    }
    if id == 2408 { // audioTimes(real, imaginary, and those of two spectra): adds their product
        let n = samples_len(es, a0);
        var at: i64[6] = [0; 6];
        for i in 6 { at[i] = samples_at(es, arg(es, ab, argc, i), TK_F64, n); if at[i] < 0 { return not_samples(es); } }
        for i in n {
            let a = f64_at(es, at[2], i); let b = f64_at(es, at[3], i); let c = f64_at(es, at[4], i); let d = f64_at(es, at[5], i);
            f64_to(es, at[0], i, f64_at(es, at[0], i) + (a * c - b * d));
            f64_to(es, at[1], i, f64_at(es, at[1], i) + (a * d + b * c));
        }
        return v_undef(), true;
    }
    return v_undef(), true;
}
// A sample by a number that may be none, as infinite speeds lead to.
fn play_at(es: const Es&, data: i64, count: i64, k: f64) -> f64 {
    return if k >= 0.0 && k < count as! f64 { f32_at(es, data, k as! i64) } else { 0.0 / 0.0 };
}
// The transform works on numbers of its own: each is read and written as bytes
// once, not once a step.
var turn_re: f64[>..] = [];
var turn_im: f64[>..] = [];
fn turn_all(es: Es&, re: i64, im: i64, cos: i64, sin: i64, size: i64, back: bool) {
    turn_re.resize(size, 0.0); turn_im.resize(size, 0.0);
    for i in size { turn_re[i] = f64_at(es, re, i); turn_im[i] = f64_at(es, im, i); }
    var half = if back { 1 } else { size >> 1 };
    var step = if back { size >> 1 } else { 1 };
    while half > 0 && step > 0 {
        for j in half {
            let wr = f64_at(es, cos, j * step); let wi = f64_at(es, sin, j * step);
            var a = j;
            while a < size {
                let b = a + half;
                let ar = turn_re[a]; let ai = turn_im[a]; let br = turn_re[b]; let bi = turn_im[b];
                if back {
                    let x = br * wr - bi * wi; let y = br * wi + bi * wr;
                    turn_re[a] = ar + x; turn_im[a] = ai + y;
                    turn_re[b] = ar - x; turn_im[b] = ai - y;
                } else {
                    let x = ar - br; let y = ai - bi;
                    turn_re[a] = ar + br; turn_im[a] = ai + bi;
                    turn_re[b] = x * wr + y * wi; turn_im[b] = y * wr - x * wi;
                }
                a += 2 * half;
            }
        }
        if back { half = half << 1; step = step >> 1; } else { half = half >> 1; step = step << 1; }
    }
    for i in size { f64_to(es, re, i, turn_re[i]); f64_to(es, im, i, turn_im[i]); }
}
