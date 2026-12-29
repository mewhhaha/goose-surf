#!/usr/bin/env python3
"""Safe, ASI-preserving JS comment and whitespace minifier for build assets.

Preserves string literals, template literals (including nested ${...}),
regex literals, and line breaks between non-empty statements so Automatic
Semicolon Insertion (ASI), line-oriented tooling, and runtime semantics are
unchanged.
"""
import sys
from pathlib import Path

REGEX_PREV_KW = frozenset({
    "return", "case", "throw", "in", "of", "typeof", "void", "delete",
    "new", "yield", "await", "else", "do", "export", "default", "extends",
})
STMT_PAREN_KW = frozenset({"if", "while", "for", "with"})


def is_id_start(c: str) -> bool:
    return c.isalpha() or c == "_" or c == "$" or ord(c) > 127


def is_id_part(c: str) -> bool:
    return c.isalnum() or c == "_" or c == "$" or ord(c) > 127


def needs_space(prev_ch: str, next_ch: str, prev_kind: str) -> bool:
    if not prev_ch or prev_ch == "\n":
        return False
    if is_id_part(prev_ch) and is_id_part(next_ch):
        return True
    if prev_ch == "+" and next_ch == "+":
        return True
    if prev_ch == "-" and next_ch == "-":
        return True
    if prev_ch == "/" and (next_ch == "/" or next_ch == "*"):
        return True
    if prev_kind == "num" and next_ch == ".":
        return True
    if prev_ch == "<" and next_ch == "!":
        return True
    if prev_kind == "kw" and next_ch == "/":
        return True
    return False


def minify_js(src: str) -> str:
    n = len(src)
    i = 0
    out = []
    tpl_stack = []
    paren_stack = []
    prev_tok = "regex_ok"
    prev_word = ""
    prev_kind = ""
    after_dot = False
    pending_space = False
    line_start = True

    def emit(s: str, kind: str = "") -> None:
        nonlocal pending_space, line_start, prev_kind
        if not s:
            return
        if pending_space and not line_start and out:
            if needs_space(out[-1][-1], s[0], prev_kind):
                out.append(" ")
        pending_space = False
        out.append(s)
        prev_kind = kind
        line_start = False

    def read_template(idx: int):
        nonlocal prev_tok, prev_word, after_dot
        buf = [src[idx]]
        idx += 1
        while idx < n:
            c = src[idx]
            if c == "\\":
                buf.append(src[idx:idx + 2])
                idx += 2
            elif c == "`":
                buf.append("`")
                idx += 1
                prev_tok = "expr_end"
                prev_word = ""
                after_dot = False
                return idx, "".join(buf), False
            elif c == "$" and idx + 1 < n and src[idx + 1] == "{":
                buf.append("${")
                idx += 2
                prev_tok = "regex_ok"
                prev_word = ""
                after_dot = False
                return idx, "".join(buf), True
            else:
                buf.append(c)
                idx += 1
        return idx, "".join(buf), False

    while i < n:
        c = src[i]
        if c in " \t\r\f\v":
            j = i + 1
            while j < n and src[j] in " \t\r\f\v":
                j += 1
            if not line_start and j < n and src[j] != "\n":
                pending_space = True
            i = j
            continue
        if c == "\n":
            pending_space = False
            if out and out[-1] != "\n":
                out.append("\n")
            line_start = True
            prev_kind = ""
            i += 1
            continue

        # Line comment //
        if c == "/" and i + 1 < n and src[i + 1] == "/":
            i += 2
            while i < n and src[i] != "\n":
                i += 1
            continue

        # Block comment /* ... */
        if c == "/" and i + 1 < n and src[i + 1] == "*":
            end = src.find("*/", i + 2)
            if end < 0:
                body = src[i + 2:]
                i = n
            else:
                body = src[i + 2:end]
                i = end + 2
            if "\n" in body:
                pending_space = False
                if out and out[-1] != "\n":
                    out.append("\n")
                line_start = True
                prev_kind = ""
            elif not line_start:
                pending_space = True
            continue

        # String literal
        if c == '"' or c == "'":
            q = c
            j = i + 1
            while j < n:
                ch = src[j]
                if ch == "\\":
                    j += 2
                elif ch == q:
                    j += 1
                    break
                else:
                    j += 1
            emit(src[i:j], "str")
            prev_tok = "expr_end"
            prev_word = ""
            after_dot = False
            i = j
            continue

        # Template literal
        if c == "`":
            i, chunk, entered_expr = read_template(i)
            emit(chunk, "tpl")
            if entered_expr:
                tpl_stack.append(0)
            continue

        if c == "{" and tpl_stack:
            tpl_stack[-1] += 1
            emit("{", "punc")
            prev_tok = "regex_ok"
            prev_word = ""
            after_dot = False
            i += 1
            continue
        if c == "}" and tpl_stack:
            if tpl_stack[-1] == 0:
                tpl_stack.pop()
                i, chunk, entered_expr = read_template(i)
                emit(chunk, "tpl")
                if entered_expr:
                    tpl_stack.append(0)
                continue
            tpl_stack[-1] -= 1
            emit("}", "punc")
            prev_tok = "regex_ok"
            prev_word = ""
            after_dot = False
            i += 1
            continue

        # Regex literal vs division operator
        if c == "/" and prev_tok == "regex_ok":
            j = i + 1
            in_cls = False
            while j < n:
                ch = src[j]
                if ch == "\\":
                    j += 2
                elif ch == "[":
                    in_cls = True
                    j += 1
                elif ch == "]" and in_cls:
                    in_cls = False
                    j += 1
                elif ch == "/" and not in_cls:
                    j += 1
                    while j < n and src[j].isalpha():
                        j += 1
                    break
                elif ch == "\n":
                    break
                else:
                    j += 1
            emit(src[i:j], "re")
            prev_tok = "expr_end"
            prev_word = ""
            after_dot = False
            i = j
            continue

        # Identifier or keyword (property names after `.` are never keywords)
        if is_id_start(c):
            j = i + 1
            while j < n and is_id_part(src[j]):
                j += 1
            word = src[i:j]
            is_kw = (not after_dot) and (word in REGEX_PREV_KW)
            emit(word, "kw" if is_kw else "id")
            if after_dot:
                prev_tok = "expr_end"
                prev_word = ""
            else:
                prev_tok = "regex_ok" if is_kw else "expr_end"
                prev_word = word
            after_dot = False
            i = j
            continue

        # Number
        if c.isdigit():
            j = i + 1
            while j < n and (src[j].isalnum() or src[j] in "._"):
                if src[j] in "eE" and j + 1 < n and src[j + 1] in "+-":
                    j += 2
                else:
                    j += 1
            emit(src[i:j], "num")
            prev_tok = "expr_end"
            prev_word = ""
            after_dot = False
            i = j
            continue

        # Spread / rest `...`
        if c == "." and i + 2 < n and src[i + 1] == "." and src[i + 2] == ".":
            emit("...", "punc")
            prev_tok = "regex_ok"
            prev_word = ""
            after_dot = False
            i += 3
            continue

        # ++ and --
        if (c == "+" and i + 1 < n and src[i + 1] == "+") or (c == "-" and i + 1 < n and src[i + 1] == "-"):
            emit(src[i:i + 2], "inc")
            prev_tok = "expr_end"
            prev_word = ""
            after_dot = False
            i += 2
            continue

        emit(c, "punc")
        if c == "(":
            paren_stack.append("stmt" if prev_word in STMT_PAREN_KW else "expr")
            prev_tok = "regex_ok"
            after_dot = False
        elif c == ")":
            kind = paren_stack.pop() if paren_stack else "expr"
            prev_tok = "regex_ok" if kind == "stmt" else "expr_end"
            after_dot = False
        elif c == "]":
            prev_tok = "expr_end"
            after_dot = False
        elif c == ".":
            prev_tok = "regex_ok"
            after_dot = True
        else:
            prev_tok = "regex_ok"
            after_dot = False
        prev_word = ""
        i += 1

    while out and out[-1] in (" ", "\n"):
        out.pop()
    out.append("\n")
    return "".join(out)


def main() -> None:
    if len(sys.argv) == 1:
        sys.stdout.write(minify_js(sys.stdin.read()))
    elif len(sys.argv) == 3:
        src = Path(sys.argv[1]).read_text(encoding="utf-8")
        Path(sys.argv[2]).write_text(minify_js(src), encoding="utf-8")
    else:
        raise SystemExit("usage: minify-js.py [input.js output.js]")


if __name__ == "__main__":
    main()
