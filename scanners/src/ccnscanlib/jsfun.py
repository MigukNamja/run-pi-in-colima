"""The JS decision counters and function recognizers over JsLexer's tokens.

A function is a `function` declaration, a method shorthand (a word followed by
a parameter list, preceded by a brace, comma, semicolon, closing brace or an
`async`/`static`/`get`/`set` modifier), or an arrow — the arrows live in
jsarrow. A `function` in property position names a property, not a signature —
after a `.` or `?.`, or as an object or class key before a `:` or `=` — and is
skipped. Decisions are the word set (if/for/while/catch/case) plus the operator
set (&&/||/??/ternary); every other token is 0.
"""

from ccnscanlib.common import brace_map, die, match_paren, prefix_sums, record
from ccnscanlib.jsarrow import js_arrow
from ccnscanlib.jslex import JS_RESERVED, JsLexer

JS_DECISIONS_WORD = frozenset({"if", "for", "while", "catch", "case"})
JS_DECISIONS_OP = frozenset({"&&", "||", "??", "?"})
JS_METHOD_PREV = frozenset({"{", ",", ";", "}", "async", "static", "get", "set"})
JS_MEMBER_ACCESS = frozenset({".", "?."})
JS_KEY_FOLLOWERS = frozenset({":", "="})


def js_decisions(toks):
    out = []
    for kind, text, _line in toks:
        if kind == "word":
            out.append(1 if text in JS_DECISIONS_WORD else 0)
        elif kind == "op":
            out.append(1 if text in JS_DECISIONS_OP else 0)
        else:
            out.append(0)
    return out


def js_property_reference(toks, index, j):
    if index > 0 and toks[index - 1][1] in JS_MEMBER_ACCESS:
        return True
    return j < len(toks) and toks[j][1] in JS_KEY_FOLLOWERS


def js_decl(path, toks, index, pairs):
    j = index + 1
    if j < len(toks) and toks[j][1] == "*":
        j += 1
    if js_property_reference(toks, index, j):
        return None
    name, j = js_decl_name(toks, index, j)
    if j >= len(toks) or toks[j][1] != "(":
        die(f"{path}:{toks[index][2]}: 'function' is not followed by a parameter list — refusing to guess")
    close = match_paren(path, toks, j)
    k = close + 1
    if k < len(toks) and toks[k][1] == "{":
        if k not in pairs:
            die(f"{path}:{toks[k][2]}: the body of {name} never closes — refusing to guess")
        return (index, pairs[k], name)
    return None


def js_decl_name(toks, index, j):
    if j < len(toks) and toks[j][0] == "word" and toks[j][1] not in JS_RESERVED:
        return (toks[j][1], j + 1)
    return (f"<function@{toks[index][2]}>", j)


def js_method(path, toks, index, pairs):
    if toks[index][1] in JS_RESERVED or index + 1 >= len(toks) or toks[index + 1][1] != "(":
        return None
    before = toks[index - 1][1] if index > 0 else ""
    if before in ("function", "*") or before not in JS_METHOD_PREV:
        return None
    close = match_paren(path, toks, index + 1)
    if close + 1 >= len(toks) or toks[close + 1][1] != "{":
        return None
    body = close + 1
    if body not in pairs:
        die(f"{path}:{toks[body][2]}: the body of {toks[index][1]} never closes — refusing to guess")
    return (index, pairs[body], toks[index][1])


def js_functions(path, text):
    toks = JsLexer(path, text).run()
    pairs = brace_map(path, toks)
    prefix = prefix_sums(js_decisions(toks))
    found = []
    seen = set()
    for index, (kind, text_, _line) in enumerate(toks):
        if kind != "word":
            continue
        hit = None
        if text_ == "function":
            hit = js_decl(path, toks, index, pairs)
        elif text_ not in JS_RESERVED:
            hit = js_method(path, toks, index, pairs)
        if hit is None or hit[1] in seen:
            continue
        seen.add(hit[1])
        found.append(record(path, toks, prefix, hit[0], hit[1], hit[2]))
    for index, (_kind, text_, _line) in enumerate(toks):
        if text_ != "=>":
            continue
        start, end, name = js_arrow(path, toks, index, pairs)
        if (start, end) in seen:
            continue
        seen.add((start, end))
        found.append(record(path, toks, prefix, start, end, name))
    return found
