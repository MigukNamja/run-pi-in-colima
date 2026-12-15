"""The bash function recognizers: a definition is a name or the `function`
keyword at column zero of its line, followed by a `(` `)` pair or straight to
the brace body.

The house prefix convention lives in graphscan (the shell module graph); this
recognizer takes every bash definition the tokenizer can prove, and refuses to
guess when the body it matched never closes.
"""

from ccnscanlib.common import raise_fault

import re

from ccnscanlib.bashdecide import bash_decisions_for
from ccnscanlib.common import raise_fault, record

BASH_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.:-]*$")
BASH_RESERVED = frozenset(
    """if elif else then do done while until for case esac in function select time until
    until coproc""".split()
)


def bash_definition(path, toks, index, pairs):
    assert 0 <= index < len(toks), f"the recognizer was sent to token {index} of {len(toks)} in {path}, and the token before it would be read from a place the lexer never emitted"
    kind, text, line = toks[index]
    assert isinstance(text, str), f"the recognizer read token {index} of {path} as {text!r}, which is not the text of a token, and a name test against it would match nothing"
    if kind != "word":
        return None
    if index > 0 and toks[index - 1][2] == line:
        return None
    if text == "function":
        return bash_keyword_definition(path, toks, index, pairs)
    if text in BASH_RESERVED or not BASH_NAME_RE.match(text):
        return None
    if index + 2 >= len(toks) or toks[index + 1][1] != "(" or toks[index + 2][1] != ")":
        return None
    return bash_body((path, toks, pairs), index, index + 3, text)


def bash_keyword_definition(path, toks, index, pairs):
    assert 0 <= index < len(toks), f"the keyword recognizer was sent to token {index} of {len(toks)} in {path}, and the word after it would be read from a place the lexer never emitted"
    assert toks[index][1] == "function", f"the keyword recognizer was sent to the word {toks[index][1]!r} at token {index} of {path}, which bash_definition() dispatches here only for the `function` keyword"
    if index + 1 >= len(toks) or toks[index + 1][0] != "word":
        return None
    name = toks[index + 1][1]
    if not BASH_NAME_RE.match(name):
        return None
    j = index + 2
    if j + 1 < len(toks) and toks[j][1] == "(" and toks[j + 1][1] == ")":
        j += 2
    return bash_body((path, toks, pairs), index, j, name)


def bash_body(src, start, body_index, name):
    path, toks, pairs = src
    assert isinstance(src, tuple) and len(src) == 3, f"the body of {name} was measured against {src!r}, which is not the (path, toks, pairs) triple the recognizer scanned; a shorter one reads the closing brace out of a token list that is not there"
    assert 0 <= start < len(toks), f"the body of {name} was measured from token {start} of {len(toks)} in {path}, and the record would report the line of a token the lexer never emitted"
    if body_index >= len(toks) or toks[body_index][1] != "{":
        raise_fault(f"{path}:{toks[start][2]}: the definition of {name} has no '{{' body — refusing to guess")
    if body_index not in pairs:
        raise_fault(f"{path}:{toks[body_index][2]}: the body of {name} never closes — refusing to guess")
    end = pairs[body_index]
    assert start < end, f"the body of {name} in {path} runs from token {start} to {end}, which is not after the token the definition opens on, so the record would report a span of zero or fewer lines"
    return (start, end, name)


def bash_functions(path, text):
    assert isinstance(text, str), f"the bash recognizers were handed {type(text).__name__} as the source of {path}, and the lexer would index characters that are not there"
    toks, pairs, prefix = bash_decisions_for(path, text)
    found = []
    for index in range(len(toks)):
        hit = bash_definition(path, toks, index, pairs)
        if hit is not None:
            found.append(record(path, (toks, prefix), hit))
    assert all(entry["path"] == path for entry in found), f"the {len(found)} definitions matched in {path} are reported against {next(entry['path'] for entry in found if entry['path'] != path)!r}, a file the recognizer never scanned"
    return found
