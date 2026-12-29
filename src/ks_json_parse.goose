// Non-unwinding RFC 8259 document parser producing json::Node trees.
// Identical semantics to stdlib json::parse without nested `return ... from`,
// avoiding whole-program unwind-frame instrumentation across the binary.
import json;

fn ks_json_string(text: const u8[:], pos: i64&, decoded: u8[>..]&) -> const u8[:], bool {
    let start = pos + 1;
    let end, escaped = json::scan_string(text, start);
    if end < 0 { return "", false; }
    pos = end + 1;
    if !escaped { return text[start..end], true; }
    return json::decode_string(text, start, end, decoded);
}

fn ks_json_member_key(member: bool, text: const u8[:], pos: i64&, decoded: u8[>..]&) -> const u8[:], bool {
    if !member { return "", true; }
    pos = json::skip_space(text, pos);
    if pos >= text.len || text[pos] != '"' { return "", false; }
    let k, ok = ks_json_string(text, pos, decoded);
    if !ok { return "", false; }
    pos = json::skip_space(text, pos);
    if pos >= text.len || text[pos] != ':' { return "", false; }
    pos++;
    return k, true;
}

fn ks_json_value(text: const u8[:], pos: i64&, c: u8, decoded: u8[>..]&) -> json::Value, bool {
    if c == '{' { return json::Value.Obj { count: 0 }, true; }
    if c == '[' { return json::Value.Arr { count: 0 }, true; }
    if c == '"' {
        let s, ok = ks_json_string(text, pos, decoded);
        if !ok { return json::Value.Null, false; }
        return json::Value.Str { s: s }, true;
    }
    if c == 't' {
        if pos + 4 > text.len || text[pos..pos + 4] != "true" { return json::Value.Null, false; }
        pos += 4;
        return json::Value.Bool { v: true }, true;
    }
    if c == 'f' {
        if pos + 5 > text.len || text[pos..pos + 5] != "false" { return json::Value.Null, false; }
        pos += 5;
        return json::Value.Bool { v: false }, true;
    }
    if c == 'n' {
        if pos + 4 > text.len || text[pos..pos + 4] != "null" { return json::Value.Null, false; }
        pos += 4;
        return json::Value.Null, true;
    }
    let n = json::scan_number(text, pos);
    if n.end <= pos { return json::Value.Null, false; }
    pos = n.end;
    if n.is_int { return json::Value.Int { v: n.int }, true; }
    return json::Value.Num { v: n.value }, true;
}

fn ks_json_parse(text: const u8[:], doc: json::Node[>..]&, decoded: u8[>..]&) -> json::Node?, bool {
    var pos = 0;
    var root: json::Node? = null;
    var parent: json::Node? = null;
    var last: json::Node? = null;
    var count = 0;
    var is_obj = false;
    var outer: json::Open[>..<] = [];
    var member = false;

    loop {
        let key, key_ok = ks_json_member_key(member, text, pos, decoded);
        if !key_ok { return null, false; }
        pos = json::skip_space(text, pos);
        if pos >= text.len { return null, false; }
        let c = text[pos];
        let val, val_ok = ks_json_value(text, pos, c, decoded);
        if !val_ok { return null, false; }
        let node .= doc.push(json::Node { next: null, first: null, key: key, val: val });
        if last { last.next .= node; } else if parent { parent.first .= node; } else { root .= node; }
        last .= node;
        count++;
        if c == '{' || c == '[' {
            outer.push(json::Open { node: parent, last: last, count: count, is_obj: is_obj });
            parent .= node;
            last .= null;
            count = 0;
            is_obj = c == '{';
            pos = json::skip_space(text, pos + 1);
            if pos >= text.len || text[pos] != (if is_obj { '}' } else { ']' }) {
                member = is_obj;
                continue;
            }
        } else {
            pos = json::skip_space(text, pos);
        }
        var more = false;
        while outer.len > 0 && pos < text.len {
            let d = text[pos];
            if d == ',' { pos++; more = true; break; }
            if d != (if is_obj { '}' } else { ']' }) { return null, false; }
            pos++;
            if parent { parent.val = if is_obj { json::Value.Obj { count: count } } else { json::Value.Arr { count: count } }; }
            let o = outer[outer.len - 1];
            outer.pop();
            parent .= o.node;
            last .= o.last;
            count = o.count;
            is_obj = o.is_obj;
            pos = json::skip_space(text, pos);
        }
        if more { member = is_obj; continue; }
        if outer.len != 0 || pos != text.len { return null, false; }
        return root, true;
    }
}
