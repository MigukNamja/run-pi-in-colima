"""The arrow recognizer: an expression body's extent and an arrow's label.

An arrow's head is the parameter list (or single parameter) before the `=>`,
minus any `async` modifiers; its label is the binding the head assigns to —
`name =` or `key:` — unless that name is reserved. An expression body extends
to the statement's last token at depth zero; a brace body is the matched pair.
"""

from ccnscanlib.common import die, match_paren_back
from ccnscanlib.jslex import JS_RESERVED


def js_expr_end(toks, index):
    depth = 0
    last = index
    for j in range(index + 1, len(toks)):
        text = toks[j][1]
        if toks[j][0] == "punct" and text in "([{":
            depth += 1
        elif toks[j][0] == "punct" and text in ")]}":
            if depth == 0:
                return last
            depth -= 1
        elif depth == 0 and text in (";", ","):
            return last
        last = j
    return last


def js_arrow_head(path, toks, index):
    j = index - 1
    if j < 0:
        die(f"{path}:{toks[index][2]}: an '=>' with nothing before it")
    if toks[j][1] == ")":
        head = match_paren_back(path, toks, j)
        base = head - 1
    else:
        base = j - 1
    while base >= 0 and toks[base][1] == "async":
        base -= 1
    label = js_arrow_label(toks, base)
    if label is not None:
        return (base - 1, label)
    start = match_paren_back(path, toks, j) if toks[j][1] == ")" else j
    return (start, f"<arrow@{toks[start][2]}>")


def js_arrow_label(toks, base):
    if base < 1 or toks[base][0] != "op" or toks[base][1] not in ("=", ":"):
        return None
    if toks[base - 1][0] != "word":
        return None
    candidate = toks[base - 1][1]
    return None if candidate in JS_RESERVED else candidate


def js_arrow(path, toks, index, pairs):
    start, name = js_arrow_head(path, toks, index)
    k = index + 1
    if k >= len(toks):
        die(f"{path}:{toks[index][2]}: an '=>' with no body")
    if toks[k][1] == "{":
        if k not in pairs:
            die(f"{path}:{toks[k][2]}: the body of {name} never closes — refusing to guess")
        return (start, pairs[k], name)
    return (start, js_expr_end(toks, index), name)
