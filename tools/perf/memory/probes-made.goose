// tools/perf/memory: where each thing was made. Kept outside `Es`, because its
// arrays must not move while something is being made.
extern fn ksl_getpid() -> i64;
var mp_born0: i32[>..] = [];   // kind 0 objects, 1 strings, 2 nodes, 3 the last growth of an older object
var mp_born1: i32[>..] = [];
var mp_born2: i32[>..] = [];
var mp_born3: i32[>..] = [];
fn ks_mp_set(kind: i64, id: i64, v: i64) {
    let room = id * 2 + 4096;
    if kind == 0 { if id >= mp_born0.len { mp_born0.resize(room, 0); } mp_born0[id] = v as! i32; }
    else if kind == 1 { if id >= mp_born1.len { mp_born1.resize(room, 0); } mp_born1[id] = v as! i32; }
    else if kind == 2 { if id >= mp_born2.len { mp_born2.resize(room, 0); } mp_born2[id] = v as! i32; }
    else { if id >= mp_born3.len { mp_born3.resize(room, 0); } mp_born3[id] = v as! i32; }
}
fn ks_mp_get(kind: i64, id: i64) -> i64 {
    if kind == 0 { return if id < mp_born0.len { mp_born0[id] as i64 } else { 0 }; }
    if kind == 1 { return if id < mp_born1.len { mp_born1[id] as i64 } else { 0 }; }
    if kind == 2 { return if id < mp_born2.len { mp_born2[id] as i64 } else { 0 }; }
    return if id < mp_born3.len { mp_born3[id] as i64 } else { 0 };
}
// Sites by the hash of the running code's numbers, and by their text.
var mp_site_of: dictionary<i64, i64> = dictionary<i64, i64> {};
var mp_site_text: u8[>..] = [];
var mp_site_at: i64[>..] = [];   // where each site's text starts; it ends where the next starts
fn ks_mp_site(key: i64) -> i64 {
    let hit = mp_site_of.get(key);
    if hit { return hit; }
    return 0;
}
fn ks_mp_new_site(key: i64, text: const u8[:]) -> i64 {
    var site: i64 = 0;
    for at, i in mp_site_at {
        let end = if i + 1 < mp_site_at.len { mp_site_at[i + 1] } else { mp_site_text.len };
        if end - at != text.len { continue; }
        var same = true;
        for b, k in text { if mp_site_text[at + k] != b { same = false; break; } }
        if same { site = i + 1; break; }
    }
    if site == 0 {
        mp_site_at.push(mp_site_text.len);
        mp_site_text.append(text);
        site = mp_site_at.len;
    }
    if !mp_site_of.contains(key) { mp_site_of.insert(key, site); }
    return site;
}
// One character of a site's text, 0 after the last, -1 after the last site.
fn ks_mp_site_char(site: i64, at: i64) -> i64 {
    if site > mp_site_at.len { return -1; }
    let end = if site < mp_site_at.len { mp_site_at[site] } else { mp_site_text.len };
    let p = mp_site_at[site - 1] + at;
    return if p < end { mp_site_text[p] as i64 } else { 0 };
}
fn ks_mp_moved() { mp_site_of.clear(); }   // code has moved: the numbers mean something else now
