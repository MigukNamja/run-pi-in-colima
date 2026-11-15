"""The bash function recognizers: a definition is a name or the `function`
keyword at column zero of its line, followed by a `(` `)` pair or straight to
the brace body.

The house prefix convention lives in graphscan (the shell module graph); this
recognizer takes every bash definition the tokenizer can prove, and refuses to
guess when the body it matched never closes.
"""

from ccnscanlib.common import die

import re

from ccnscanlib.bashdecide import bash_decisions_for
from ccnscanlib.common import die, record

BASH_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.:-]*$")
BASH_RESERVED = frozenset(
    """if elif else then do done while until for case esac in function select time until
    until coproc""".split()
)


def bash_definition(path, toks, index, pairs):
    kind, text, line = toks[index]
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
    return bash_body(path, toks, index, index + 3, text, pairs)


def bash_keyword_definition(path, toks, index, pairs):
    if index + 1 >= len(toks) or toks[index + 1][0] != "word":
        return None
    name = toks[index + 1][1]
    if not BASH_NAME_RE.match(name):
        return None
    j = index + 2
    if j + 1 < len(toks) and toks[j][1] == "(" and toks[j + 1][1] == ")":
        j += 2
    return bash_body(path, toks, index, j, name, pairs)


def bash_body(path, toks, start, body_index, name, pairs):
    if body_index >= len(toks) or toks[body_index][1] != "{":
        die(f"{path}:{toks[start][2]}: the definition of {name} has no '{{' body — refusing to guess")
    if body_index not in pairs:
        die(f"{path}:{toks[body_index][2]}: the body of {name} never closes — refusing to guess")
    return (start, pairs[body_index], name)


def bash_functions(path, text):
    toks, pairs, prefix = bash_decisions_for(path, text)
    found = []
    for index in range(len(toks)):
        hit = bash_definition(path, toks, index, pairs)
        if hit is not None:
            found.append(record(path, toks, prefix, hit[0], hit[1], hit[2]))
    return found
