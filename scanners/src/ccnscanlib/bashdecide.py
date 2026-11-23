"""The bash decision counters: the word pass and the case pass over BashLexer's
tokens.

Words if/elif/for/while/until and operators &&/|| decide; inside a `[[ … ]]`
the `-a`/`-o` test operators decide too, tracked by the double-bracket depth.
A `case` counts one per pattern branch: the stack walks header → `in` → each
`)` (the branch, counted) → the `;;`/`;&`/`;;&` that returns it to `expect`,
and `esac` closes the case.
"""

from ccnscanlib.bashlex import BashLexer
from ccnscanlib.common import brace_map, prefix_sums

BASH_DECISIONS_WORD = frozenset({"if", "elif", "for", "while", "until"})
BASH_DECISIONS_OP = frozenset({"&&", "||"})
BASH_CASE_ENDS = (";;", ";&", ";;&")
BASH_DB_OPERATORS = ("-a", "-o")
BASH_CASE_PREV = frozenset({";", ";;", ";&", ";;&", "&&", "||", "|", "&", "then", "do", "else", "{", "(", "}"})


def bash_decisions(toks):
    dec = [0] * len(toks)
    bash_word_pass(toks, dec)
    bash_case_pass(toks, dec)
    return dec


def bash_word_pass(toks, dec):
    index = 0
    in_db = 0
    while index < len(toks):
        kind, text, _line = toks[index]
        nxt = toks[index + 1][1] if index + 1 < len(toks) else ""
        delta = bash_db_delta(text, nxt, in_db)
        if delta:
            in_db += delta
            index += 2
            continue
        if bash_word_decision(kind, text, in_db):
            dec[index] += 1
        index += 1


def bash_db_delta(text, nxt, in_db):
    if text == "[" and nxt == "[":
        return 1
    if text == "]" and nxt == "]" and in_db > 0:
        return -1
    return 0


def bash_word_decision(kind, text, in_db):
    if kind == "word" and text in BASH_DECISIONS_WORD:
        return True
    if kind == "punct" and text in BASH_DECISIONS_OP:
        return True
    return kind == "word" and in_db > 0 and text in BASH_DB_OPERATORS


def bash_case_pass(toks, dec):
    stack = []
    for index, (kind, text, _line) in enumerate(toks):
        bash_case_step(toks, dec, stack, index, kind, text)


def bash_case_step(toks, dec, stack, index, kind, text):
    if kind == "word" and text == "case":
        if bash_statement_start(toks, index, BASH_CASE_PREV):
            stack.append("header")
        return
    if not stack:
        return
    bash_case_token(dec, stack, index, kind, text)


def bash_case_token(dec, stack, index, kind, text):
    state = stack[-1]
    if state == "header":
        if kind == "word" and text == "in":
            stack[-1] = "expect"
        return
    if bash_case_closes(stack, kind, text):
        return
    if state == "expect" and text == ")":
        dec[index] += 1
        stack[-1] = "body"


def bash_case_closes(stack, kind, text):
    if text in BASH_CASE_ENDS:
        stack[-1] = "expect"
        return True
    if kind == "word" and text == "esac":
        stack.pop()
        return True
    return False


def bash_statement_start(toks, index, allowed_prev):
    if index == 0 or toks[index - 1][2] != toks[index][2]:
        return True
    return toks[index - 1][1] in allowed_prev


def bash_decisions_for(path, text):
    toks = BashLexer(path, text).run()
    return toks, brace_map(path, toks), prefix_sums(bash_decisions(toks))
