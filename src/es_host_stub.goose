// Default host hooks for the standalone engine (no DOM).
import es_vm;
import es_run;

fn host_shared(es: Es&, id: i64, at: i64, offset: i64, size: i64, write: bool) {}
fn host_leaf(es: Es&, op: i64, base: i64, argc: i64) -> bool { return false; }
fn host_style_get(es: Es&, p: i64, key: i64) -> Val, bool { return v_undef(), false; }
fn host_discard_matches(es: Es&) {}
fn host_discard_text(es: Es&, all: bool) {}
fn host_init(es: Es&) { let _g = es.global; }
recursive fn native_host(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let _x = id;
    return v_undef(), true;
}
recursive fn host_eval(es: Es&, realm: i64, code: Val, parts: Val) -> Val, bool { return code, true; }
recursive fn host_code(es: Es&, realm: i64, part: Val) -> Val, bool { return part, true; }
fn console_call(es: Es&, id: i64, ab: i64, argc: i64) { let _i = id; }
recursive fn host_report(es: Es&, e: Val) { report_uncaught(es, e); }
recursive fn host_report_of(es: Es&, callback: Val, e: Val) { report_uncaught(es, e); }
fn host_muted(es: Es&) -> bool { return false; }
recursive fn host_pause(es: Es&, exception: bool, rejection: bool, handled: i64, bp_pc: i64) {}
fn host_script_event(es: Es&, file: i64, world: i64, failed: bool) {}
fn host_timer_ran(es: Es&) {}
fn host_timer_start(es: Es&) -> i64 { return -1; }
recursive fn host_timer_done(es: Es&, start: i64, repeat: bool, handler: Val) {}
fn host_job_start(es: const Es&) -> i64 { return -1; }
recursive fn host_job_done(es: Es&, start: i64, rejected: bool) -> i64 { return -1; }
fn host_clock(es: Es&) {}
fn host_timer_base(es: Es&) -> i64 { return es.now_ticks; }
fn host_now_ms(es: Es&) -> f64 { return 1767225600000.0 + ((es.now_ticks / 10) as f64); }
fn host_now_ms_fast() -> f64 { return -1.0; }

fn node_interface(es: Es&, n: i64, nr: i64) -> i64 { return -1; }
fn vt_forget(es: Es&, i: i64) { }
