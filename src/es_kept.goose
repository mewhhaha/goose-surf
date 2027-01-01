// The browser's own scripts (the prelude) and the page share one set of
// built-in objects. A page may change them: replace String.prototype.replace,
// add a getter to Object.prototype, assign another Map to its window. The
// prelude must not notice. It handles things that the page may not see, such
// as pictures of other sites, and would hand them to the page's functions.
//
// So before a page changes a built-in for the first time, a copy of it is
// made. From then on the prelude looks things up in the copy, the page in the
// original. As long as nobody changes built-ins, this costs nothing.
//
// Obj.seed_idx tells which objects are built-ins:
//   -1            ordinary
//   SEED_STOCK    a built-in, unchanged
//   SEED_GLOBAL   a window or the global object of a worker. Pages write to it
//                 all the time, so only the built-ins that they replace there
//                 are noted, in an object that holds nothing else. What pages
//                 make or replace on it has the flag PF_PAGE: isolated worlds
//                 inherit from the window, but don't see that.
//   SEED_KEPT     a built-in with a copy
// and from 0 on one whose properties still wait in seed_objs. Compiled code
// (es_jit.c) reads objects from -1 down itself, writes only what plain_write
// allows, and leaves the rest to the functions here.
import es_core;
import es_vm;

const SEED_STOCK: i64 = -2;
const SEED_GLOBAL: i64 = -3;
const SEED_KEPT: i64 = 0x7FFFFFFF;

// Is the innermost function that runs one of the prelude's? Built-in functions
// have no frame: what they look up counts as looked up by their caller.
fn prelude_runs(es: const Es&) -> bool {
    return es.fp > 0 && es.page_view != es.fp && clean_side(es, es.frames[es.fp - 1].tmpl);
}
// Does code of a page run, or a built-in function that it called?
fn page_runs(es: const Es&) -> bool {
    return es.fp > 0 && !es.loading_prelude && !es.gc_host && !clean_side(es, es.frames[es.fp - 1].tmpl);
}
// Does code of an isolated world run?
fn world_runs(es: const Es&) -> bool { return es.fp > 0 && world_off(es.frames[es.fp - 1].world) != 0; }
// The prelude does not see what scripts declare with let, const or class. An
// isolated world sees its own declarations, which have a key of their own.
fn sees_lex(es: const Es&, world: i64) -> bool { return world_off(world) != 0 || !prelude_runs(es); }
// Lists, styles and the like are proxies with traps in the prelude. When the
// page asks one for a property, it has to find what it put on the prototype
// itself. So call trap_enter before and trap_leave after a trap. While it runs,
// Reflect and `in` (page_view_on, page_view_off) look where the page would.
// When the prelude asks, its traps find the copies as all its code does.
fn trap_enter(es: Es&) -> i64 {
    let was = es.page_trap;
    es.page_trap = if es.kept_any && !prelude_runs(es) { es.fp + 1 } else { -1 };
    return was;
}
fn trap_leave(es: Es&, was: i64) { es.page_trap = was; }
fn page_view_on(es: Es&) -> i64 {
    let was = es.page_view;
    if es.page_trap == es.fp { es.page_view = es.fp; }
    return was;
}
fn page_view_off(es: Es&, was: i64) { es.page_view = was; }
// What caches of property lookups compare. The two sides find different
// properties once there are copies, so they don't share entries.
fn lookup_ver(es: const Es&) -> i32 {
    let ver = es.proto_ver * 2;
    return (if es.kept_any && prelude_runs(es) { ver + 1 } else { ver }) as! i32;
}
fn kept_copy(es: Es&, o: i64) -> i64 {
    let p = own_prop(es, o, es.kept_key);
    return if p >= 0 { pv_r(es.props[p].v) } else { -1 };
}
// The object to look in for `o`.
fn kept_view(es: Es&, o: i64) -> i64 {
    if es.objs[o].seed_idx != SEED_KEPT || !prelude_runs(es) { return o; }
    return kept_copy(es, o);
}
// Where the prelude finds the built-in `name` that a page replaced in its window, or -1.
fn kept_global(es: Es&, global: i64, name: i64) -> i64 {
    if !es.kept_any || !prelude_runs(es) { return -1; }
    let copy = kept_copy(es, global);
    return if copy >= 0 && own_prop(es, copy, name) >= 0 { copy } else { -1 };
}
// Would a page make a global, if `o` got the property `key` now? add_prop marks
// what code of the page adds itself, page_made what the prelude added for it.
fn page_makes(es: Es&, o: i64, key: i64) -> bool {
    return es.objs[o].seed_idx == SEED_GLOBAL as i32 && page_runs(es) && own_prop(es, o, key) < 0;
}
fn page_made(es: Es&, o: i64, key: i64) {
    let p = own_prop(es, o, key);
    if p >= 0 { es.props[p].flags = es.props[p].flags | (PF_PAGE as u8); }
}
// The built-in `key` that a page replaced in object `o`, or -1.
fn kept_prop(es: Es&, o: i64, key: i64) -> i64 {
    let copy = if es.kept_any { kept_copy(es, o) } else { -1 };
    return if copy >= 0 { own_prop(es, copy, key) } else { -1 };
}
// Whether an isolated world finds global `name` in the page's window.
fn world_shares(es: Es&, global: i64, name: i64) -> bool {
    let p = own_prop(es, global, name);
    return p >= 0 && (es.props[p].flags & PF_PAGE) == 0;
}
fn stock_kind(es: const Es&, o: i64) -> i64 {
    let s: i64 = es.objs[o].seed_idx;
    return if s < 0 || s == SEED_KEPT { s } else { es.seed_objs[s].seed_idx as i64 };
}
fn kept_hold(es: Es&, o: i64, copy: i64) {
    if es.kept_key == 0 {
        let s = sym_new(es, A_EMPTY);
        es.syms[s].private_kind = 3;
        es.kept_key = key_sym(s);
    }
    add_prop(es, o, es.kept_key, v_obj(copy), 0);
    es.kept_any = true;
    es.proto_ver += 1;
}
fn kept_add(es: Es&, copy: i64, p: i64) {
    let pr = es.props[p];
    if (pr.flags & PF_ACCESSOR) == 0 { add_prop(es, copy, pr.key, val_unpack(pr.v), pr.flags as i64); return; }
    let pair = es.accessors[prop_access(pr)];
    let at = add_prop(es, copy, pr.key, v_undef(), pr.flags as i64);
    set_access(es, at, pair.getter, pair.setter);
}
// May a script overwrite property `p` of `o` without kept_before_write?
fn plain_write(es: const Es&, o: i64, p: i64) -> bool {
    let s = es.objs[o].seed_idx;
    return s == -1 || (s == SEED_GLOBAL && pv_k(es.props[p].v) != VK_OBJ);
}
// Call this before a script changes property `key` of an object whose seed_idx
// isn't -1, and before looking the property up. When the prelude itself makes
// the change, this returns the copy that has to change as well, otherwise -1.
fn kept_before_write(es: Es&, o: i64, key: i64) -> i64 {
    let kind = stock_kind(es, o);
    if kind == -1 || es.loading_prelude || es.gc_host { return -1; }
    let own_code = prelude_runs(es);
    if kind == SEED_KEPT { return if own_code { kept_copy(es, o) } else { -1 }; }
    if kind == SEED_GLOBAL {
        let copy = if es.kept_any { kept_copy(es, o) } else { -1 };
        let noted = if copy >= 0 { own_prop(es, copy, key) } else { -1 };
        if own_code {
            if noted >= 0 {
                remove_prop(es, copy, noted);
                let p = own_prop(es, o, key);
                if p >= 0 { es.props[p].flags = es.props[p].flags & ~(PF_PAGE as u8); }
            }
            return -1;
        }
        if noted < 0 { keep_global(es, o, copy, key); }
        return -1;
    }
    if own_code { return -1; }
    if es.objs[o].seed_idx >= 0 { seed_materialize_all_props(es, o); }
    if es.objs[o].callable { materialize(es, o); }
    let copy = obj_new(es, es.objs[o].proto, if es.objs[o].cls == OC_ARRAY { OC_ARRAY } else { OC_PLAIN });
    var p: i64 = es.objs[o].first;
    while p >= 0 {
        kept_add(es, copy, p);
        p = es.props[p].next;
    }
    kept_hold(es, o, copy);
    es.objs[o].seed_idx = SEED_KEPT as i32;
    return -1;
}
fn keep_global(es: Es&, global: i64, held: i64, key: i64) {
    let p = own_prop(es, global, key);
    // What the page put there itself is no concern of the prelude.
    if p < 0 || (es.props[p].flags & PF_PAGE) != 0 { return; }
    let pr = es.props[p];
    var f: i64 = -1;
    if (pr.flags & PF_ACCESSOR) != 0 {
        let pair = es.accessors[prop_access(pr)];
        f = if pair.getter >= 0 { pair.getter } else { pair.setter };
    } else if pv_k(pr.v) == VK_OBJ { f = pv_r(pr.v); }
    if f < 0 || es.objs[f].seed_idx == -1 { return; }
    var copy = held;
    if copy < 0 {
        copy = obj_new(es, -1, OC_PLAIN);
        kept_hold(es, global, copy);
    }
    kept_add(es, copy, p);
    es.props[p].flags = es.props[p].flags | (PF_PAGE as u8);
    es.proto_ver += 1;
}

// Mark every built-in that a page can get hold of: all that hangs on the
// window and on the built-in prototypes by properties. What only the prelude
// reaches, by its variables and hidden symbols, stays ordinary.
fn stock_visit(es: Es&, o: i64, todo: i64[>..]&) {
    if o < 0 || es.objs[o].seed_idx != -1 { return; }
    let cls = es.objs[o].cls;
    if cls == OC_NODE || cls == OC_PROXY { return; }
    es.objs[o].seed_idx = SEED_STOCK as i32;
    todo.push(o);
}
fn stock_mark(es: Es&, r: i64) {
    var todo: i64[>..] = [];
    let global: i64 = es.realms[r].global;
    let roots = intrinsic_roots();
    for id in roots { stock_visit(es, if r == 0 { id } else { intrinsic_in(es, r, id) }, todo); }
    if es.objs[global].seed_idx == -1 {
        es.objs[global].seed_idx = SEED_GLOBAL as i32;
        todo.push(global);
    }
    while todo.len > 0 {
        let o = todo.pop();
        stock_visit(es, es.objs[o].proto as i64, todo);
        var p: i64 = es.objs[o].first;
        while p >= 0 {
            let pr = es.props[p];
            if !unseen_key(es, pr.key as i64) {
                if (pr.flags & PF_ACCESSOR) != 0 {
                    let pair = es.accessors[prop_access(pr)];
                    stock_visit(es, pair.getter as i64, todo);
                    stock_visit(es, pair.setter as i64, todo);
                } else if pv_k(pr.v) == VK_OBJ { stock_visit(es, pv_r(pr.v), todo); }
            }
            p = pr.next;
        }
    }
}
// The same for what frames start from.
fn stock_visit_seed(es: Es&, ref: i64, todo: i64[>..]&) {
    let j = -2 - ref - SEED_LINKS;
    if ref >= -1 || j < 0 || es.seed_objs[j].seed_idx != -1 { return; }
    let cls = es.seed_objs[j].cls;
    if cls == OC_NODE || cls == OC_PROXY { return; }
    es.seed_objs[j].seed_idx = SEED_STOCK as i32;
    todo.push(j);
}
fn stock_mark_seeds(es: Es&) {
    if es.kept_seeds || es.seed_objs.len == 0 { return; }
    es.kept_seeds = true;
    var todo: i64[>..] = [];
    for i in INTRINSICS { stock_visit_seed(es, es.seed_intrinsics[i] as i64, todo); }
    es.seed_objs[0].seed_idx = SEED_GLOBAL as i32;
    todo.push(0);
    while todo.len > 0 {
        let so = es.seed_objs[todo.pop()];
        stock_visit_seed(es, so.proto as i64, todo);
        for i in so.count {
            let sp = es.seed_props[(so.first as i64) + i];
            if unseen_key(es, sp.key as i64) { continue; }
            if (sp.flags & PF_ACCESSOR) != 0 {
                stock_visit_seed(es, ((sp.v as! u32) as! i32) as i64, todo);
                stock_visit_seed(es, (((sp.v >> 32) as! u32) as! i32) as i64, todo);
            } else if pv_k(sp.v) == VK_OBJ { stock_visit_seed(es, pv_r(sp.v), todo); }
        }
    }
}
