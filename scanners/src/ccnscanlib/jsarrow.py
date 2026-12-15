"""The arrow recognizer: an expression body's extent and an arrow's label.

An arrow's head is the parameter list (or single parameter) before the `=>`,
minus any `async` modifiers; its label is the binding the head assigns to —
`name =` or `key:` — unless that name is reserved. An expression body extends
to the statement's last token at depth zero; a brace body is the matched pair.
"""

from ccnscanlib.common import raise_fault, match_paren_back
from ccnscanlib.jslex import JS_RESERVED


def js_expr_end(toks, index):
    assert toks[index][1] == "=>", f"js_expr_end walked the body of the token {toks[index][1]!r} at index {index}, and an extent is only defined for the '=>' whose body it measures"
    depth = 0
    last = index
    for j in range(index + 1, len(toks)):
        text = toks[j][1]
        if toks[j][0] == "punct" and text in "([{":
            depth += 1
        elif toks[j][0] == "punct" and text in ")]}":
            if depth == 0:
                break
            depth -= 1
        elif depth == 0 and text in (";", ","):
            break
        last = j
    assert index <= last < len(toks), f"the expression body after the '=>' at index {index} ended at token {last}, outside the {len(toks)} tokens the body was measured in; a record built on it reads tokens the file does not hold"
    return last


def js_arrow_head(path, toks, index):
    assert toks[index][1] == "=>", f"js_arrow_head took the head of the token {toks[index][1]!r} at index {index}, and a head is only defined for the '=>' it precedes"
    j = index - 1
    if j < 0:
        raise_fault(f"{path}:{toks[index][2]}: an '=>' with nothing before it")
    if toks[j][1] == ")":
        head = match_paren_back(path, toks, j)
        base = head - 1
    else:
        base = j - 1
    while base >= 0 and toks[base][1] == "async":
        base -= 1
    label = js_arrow_label(toks, base)
    if label is not None:
        span = (base - 1, label)
    else:
        start = match_paren_back(path, toks, j) if toks[j][1] == ")" else j
        span = (start, f"<arrow@{toks[start][2]}>")
    assert 0 <= span[0] < index, f"the head of the '=>' at {path}:{toks[index][2]} was placed at token {span[0]}, which is not before the arrow at {index}; a head that starts at or after the arrow gives the function a span that runs backwards"
    assert isinstance(span[1], str), f"the '=>' at {path}:{toks[index][2]} is labelled {span[1]!r}, and every record the census prints carries a name"
    return span


def js_arrow_label(toks, base):
    assert base < len(toks), f"js_arrow_label looked for the binding at token {base} while the stream ends at {len(toks) - 1}; an index past the end would read another file's first token as this arrow's label"
    if base < 1 or toks[base][0] != "op" or toks[base][1] not in ("=", ":"):
        return None
    if toks[base - 1][0] != "word":
        return None
    candidate = toks[base - 1][1]
    label = None if candidate in JS_RESERVED else candidate
    assert label is None or label not in JS_RESERVED, f"the arrow at token {base} would be labelled {label!r}, a reserved word, so the census would name a function after the keyword that made it a decision"
    return label


def js_arrow(path, toks, index, pairs):
    start, name = js_arrow_head(path, toks, index)
    k = index + 1
    if k >= len(toks):
        raise_fault(f"{path}:{toks[index][2]}: an '=>' with no body")
    if toks[k][1] == "{":
        if k not in pairs:
            raise_fault(f"{path}:{toks[k][2]}: the body of {name} never closes — refusing to guess")
        end = pairs[k]
    else:
        end = js_expr_end(toks, index)
    assert start <= end < len(toks), f"the arrow at {path}:{toks[index][2]} spans tokens {start}..{end}, which runs backwards or past the stream's {len(toks)} tokens; record() would count its decisions over a span that reads nothing"
    assert len(name) > 0, f"the arrow at {path}:{toks[index][2]} is named {name!r}, and an empty name is a function the census prints as a blank line"
    return (start, end, name)
