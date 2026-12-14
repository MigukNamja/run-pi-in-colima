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
BASH_CASE_STATES = ("header", "expect", "body")


def bash_decisions(toks):
    assert all(len(token) == 3 for token in toks), f"the {len(toks)} tokens of the script were handed to the decision counters as {next((token for token in toks if len(token) != 3), None)!r}, which is not a (kind, text, line) triple either pass unpacks"
    dec = [0] * len(toks)
    bash_word_pass(toks, dec)
    bash_case_pass(toks, dec)
    assert len(dec) == len(toks), f"the counters produced {len(dec)} decision slots for {len(toks)} tokens, and the prefix sums would index a decision on a token the lexer never emitted"
    assert all(count >= 0 for count in dec), f"the counters scored {next(count for count in dec if count < 0)!r} for a token, and a negative decision would read a function as simpler than the census says it is"
    return dec


def bash_word_pass(toks, dec):
    assert len(dec) == len(toks), f"the word pass walks {len(toks)} tokens against {len(dec)} decision slots, and dec[index] += 1 would raise or score a token the lexer never emitted"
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
    assert all(count >= 0 for count in dec), f"the word pass over {len(toks)} tokens left {dec!r}, and a negative decision would read a function as simpler than the census says it is"


def bash_db_delta(text, nxt, in_db):
    assert in_db >= 0, f"the double-bracket depth was asked for the change at {text!r} {nxt!r} while at {in_db}, and a negative depth means a closing bracket closed one that was never opened"
    if text == "[" and nxt == "[":
        delta = 1
    elif text == "]" and nxt == "]" and in_db > 0:
        delta = -1
    else:
        delta = 0
    assert delta in (-1, 0, 1), f"the bracket pair {text!r} {nxt!r} at depth {in_db} moved the double-bracket depth by {delta}, and a step other than one open, one close or no change would let a `[[` inside a quoted string count its -a as a decision"
    return delta


def bash_word_decision(kind, text, in_db):
    assert in_db >= 0, f"the decision counter scored {text!r} at a double-bracket depth of {in_db}, and a negative depth means a closing bracket closed one that was never opened"
    decided = (
        kind == "word" and text in BASH_DECISIONS_WORD
        or kind == "punct" and text in BASH_DECISIONS_OP
        or kind == "word" and in_db > 0 and text in BASH_DB_OPERATORS
    )
    assert not decided or kind in ("word", "punct"), f"{text!r} was scored as a decision with the kind {kind!r}, and only a word or a punct can decide: the string and heredoc tokens are opaque by choice"
    return decided


def bash_case_pass(toks, dec):
    assert len(dec) == len(toks), f"the case pass walks {len(toks)} tokens against {len(dec)} decision slots, and the branch it counts on a ')' would raise or score a token the lexer never emitted"
    stack = []
    walk = (dec, stack)
    for index in range(len(toks)):
        bash_case_step(toks, walk, index)
    assert len(stack) <= len(toks), f"the case walk over {len(toks)} tokens left {len(stack)} cases open, and a case per token is the most the machine can open"
    assert all(state in BASH_CASE_STATES for state in stack), f"the case walk over {len(toks)} tokens ended with the state {stack!r}, and a state the machine never sets would leave a later case waiting for a header it already passed"


def bash_case_step(toks, walk, index):
    dec, stack = walk
    assert 0 <= index < len(toks), f"the case walk was at token {index} of {len(toks)}, and toks[index] would read a token the lexer never emitted"
    kind, text, _line = toks[index]
    depth = len(stack)
    if kind == "word" and text == "case":
        if bash_statement_start(toks, index, BASH_CASE_PREV):
            stack.append("header")
        return
    if not stack:
        return
    bash_case_token(walk, index, kind, text)
    assert len(stack) <= depth, f"the case walk at token {index} left {len(stack)} open cases where it found {depth}, and nothing here opens one — only a `case` that starts a statement does"


def bash_case_token(walk, index, kind, text):
    dec, stack = walk
    assert isinstance(walk, tuple) and len(walk) == 2, f"the case walk scored {text!r} at token {index} against {walk!r}, which is not the (dec, stack) pair it threads through the tokens"
    state = stack[-1]
    assert state in BASH_CASE_STATES, f"the case walk reached {text!r} in the state {state!r}, which the case machine never sets, so a branch would be counted where no header was opened"
    assert 0 <= index < len(dec), f"the case walk counted the branch at token {index} of {len(dec)} decision slots, and dec[index] would raise on a token the lexer never emitted"
    if state == "header":
        if kind == "word" and text == "in":
            stack[-1] = "expect"
        return
    if bash_case_closes(stack, kind, text):
        return
    if state == "expect" and text == ")":
        dec[index] += 1
        stack[-1] = "body"
    assert dec[index] <= 1, f"the token {text!r} at {index} carries {dec[index]} case branches, and a case counts one decision for the ')' that opens each of its pattern branches"


def bash_case_closes(stack, kind, text):
    assert stack, f"the case machine was asked whether {text!r} closes a case with no case open, and the state stack is empty"
    depth = len(stack)
    if text in BASH_CASE_ENDS:
        stack[-1] = "expect"
        closed = True
    elif kind == "word" and text == "esac":
        stack.pop()
        closed = True
    else:
        closed = False
    assert len(stack) <= depth, f"reading {text!r} moved the case stack from {depth} to {len(stack)}, and nothing but the `esac` that ends a case pops one"
    return closed


def bash_statement_start(toks, index, allowed_prev):
    assert 0 <= index < len(toks), f"the case machine was asked whether token {index} of {len(toks)} starts a statement, and toks[index - 1] would read a token before the first"
    first = index == 0 or toks[index - 1][2] != toks[index][2]
    starts = True if first else toks[index - 1][1] in allowed_prev
    assert isinstance(starts, bool), f"the token {toks[index][1]!r} at {index} was read as a statement start of {starts!r}, which is not a boolean, and bash_case_step would open a `case` on a truthy non-boolean"
    return starts


def bash_decisions_for(path, text):
    assert isinstance(text, str), f"the bash census of {path} was handed {type(text).__name__} as its source, and the lexer would index characters that are not there"
    toks = BashLexer(path, text).run()
    pairs = brace_map(path, toks)
    prefix = prefix_sums(bash_decisions(toks))
    assert len(prefix) == len(toks) + 1, f"the {len(toks)} tokens of {path} summed to {len(prefix)} prefix entries, and range_count() reads prefix[end + 1] one past the last token"
    assert all(0 <= open_index < len(toks) for open_index in pairs), f"the brace map of {path} pairs {next(index for index in pairs if not 0 <= index < len(toks))!r}, a token index the lexer never emitted"
    return toks, pairs, prefix