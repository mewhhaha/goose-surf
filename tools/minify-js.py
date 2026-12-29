#!/usr/bin/env python3
"""Safe, ASI-preserving JS comment and whitespace minifier for build assets.

Preserves string literals, template literals (including nested ${...}),
regex literals, and line breaks between non-empty statements so Automatic
Semicolon Insertion (ASI) and runtime semantics are unchanged.
"""
import sys
from pathlib import Path

REGEX_PREV_KW = frozenset({
    "return", "case", "throw", "in", "of", "typeof", "void", "delete",
    "new", "yield", "await", "else", "do", "export", "default", "extends",
})
STMT_PAREN_KW = frozenset({"if", "while", "for", "with"})


def minify_js(src: str) -> str:
    n = len(src)
    i = 0
    out = []
    tpl_stack = []
    paren_stack = []
    prev_tok = "regex_ok"
    prev_word = ""
    line_start = True

    def is_id_start(c: str) -> bool:
        return c.isalpha() or c == "_" or c == "$" or ord(c) > 127

    def is_id_part(c: str) -> bool:
        return c.isalnum() or c == "_" or c == "$" or ord(c) > 127

    def read_template(idx: int):
        nonlocal prev_tok, prev_word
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
                return idx, "".join(buf), False
            elif c == "$" and idx + 1 < n and src[idx + 1] == "{":
                buf.append("${")
                idx += 2
                prev_tok = "regex_ok"
                prev_word = ""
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
                if not out or out[-1] != " ":
                    out.append(" ")
            i = j
            continue
        if c == "\n":
            while out and out[-1] == " ":
                out.pop()
            if out and out[-1] != "\n":
                out.append("\n")
            line_start = True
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
                while out and out[-1] == " ":
                    out.pop()
                if out and out[-1] != "\n":
                    out.append("\n")
                line_start = True
            elif not line_start and out and out[-1] != " ":
                out.append(" ")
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
            out.append(src[i:j])
            prev_tok = "expr_end"
            prev_word = ""
            line_start = False
            i = j
            continue

        # Template literal
        if c == "`":
            i, chunk, entered_expr = read_template(i)
            out.append(chunk)
            if entered_expr:
                tpl_stack.append(0)
            line_start = False
            continue

        if c == "{" and tpl_stack:
            tpl_stack[-1] += 1
            out.append("{")
            prev_tok = "regex_ok"
            prev_word = ""
            line_start = False
            i += 1
            continue
        if c == "}" and tpl_stack:
            if tpl_stack[-1] == 0:
                tpl_stack.pop()
                i, chunk, entered_expr = read_template(i)
                out.append(chunk)
                if entered_expr:
                    tpl_stack.append(0)
                line_start = False
                continue
            tpl_stack[-1] -= 1
            out.append("}")
            prev_tok = "regex_ok"
            prev_word = ""
            line_start = False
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
            out.append(src[i:j])
            prev_tok = "expr_end"
            prev_word = ""
            line_start = False
            i = j
            continue

        # Identifier or keyword
        if is_id_start(c):
            j = i + 1
            while j < n and is_id_part(src[j]):
                j += 1
            word = src[i:j]
            out.append(word)
            prev_tok = "regex_ok" if word in REGEX_PREV_KW else "expr_end"
            prev_word = word
            line_start = False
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
            out.append(src[i:j])
            prev_tok = "expr_end"
            prev_word = ""
            line_start = False
            i = j
            continue

        # ++ and --
        if (c == "+" and i + 1 < n and src[i + 1] == "+") or (c == "-" and i + 1 < n and src[i + 1] == "-"):
            out.append(src[i:i + 2])
            prev_tok = "expr_end"
            prev_word = ""
            line_start = False
            i += 2
            continue

        out.append(c)
        if c == "(":
            paren_stack.append("stmt" if prev_word in STMT_PAREN_KW else "expr")
            prev_tok = "regex_ok"
        elif c == ")":
            kind = paren_stack.pop() if paren_stack else "expr"
            prev_tok = "regex_ok" if kind == "stmt" else "expr_end"
        elif c == "]":
            prev_tok = "expr_end"
        else:
            prev_tok = "regex_ok"
        prev_word = ""
        line_start = False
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
