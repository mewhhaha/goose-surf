// What the matcher of regular expressions had to keep for a very long text goes back to the system.
import es_regex;

// Takes the address of one number: a struct that the host can see costs the engine 2 MB of code.
extern fn ksl_discard(first: i32&, size: i64) -> i64;

fn host_discard_matches(es: Es&) {
    es.re_next.push(ReNext { op: 0, b: 0, c: 0, next: 0 });
    es.re_undo.push(ReUndo { op: 0, pos: 0, k: 0, nexts: 0 });
    let _next = ksl_discard(es.re_next[0].op, RE_STATE_LIMIT * 16);
    let _undo = ksl_discard(es.re_undo[0].op, RE_STATE_LIMIT * 16);
    es.re_next.clear();
    es.re_undo.clear();
}
