"""Shared primitives: the loud failure, the pinned regexes, the quote-aware
line stripper. Everything downstream imports from here; nothing here imports
from the package."""

import re
import sys

FUNC_DEF_RE = re.compile(r"^([a-z][a-z0-9]*_[a-z0-9_]+)\s*\(\)")
SOURCE_RE = re.compile(r"^\s*source\s+(\S+)")
GIT_HASH_RE = re.compile(r"^[0-9a-f]{7,40}$")


class GraphFault(Exception):
    """A refusal the scanner printed and the entry point turns into an exit code.

    Every handler in this package is narrow, so a raise here travels to the
    entry the same way sys.exit used to.
    """

    def __init__(self, code):
        assert isinstance(code, int) and code > 0, f"the refusal carries the exit code {code!r}, and a code that is not a positive integer is the crash a refusal exists to avoid"
        self.code = code
        assert self.code == code, f"the refusal built for {code!r} carries {self.code!r}, and the entry point reads that code off the instance it catches"


def raise_graph_fault(message):
    assert isinstance(message, str), f"raise_graph_fault writes one fault line for the operator and was handed {message!r} of type {type(message).__name__} — a fault line that is not text raises inside the print instead of naming what stopped the run"
    assert message.strip() != "", f"raise_graph_fault was handed the blank fault line {message!r}, and a run that stops on 'ERROR:' with nothing after it names no fault and no run"
    print(f"ERROR: {message}", file=sys.stderr)
    raise GraphFault(1)


def quote_step(in_single, in_double, ch):
    """The quote-state machine: returns (in_single, in_double) after ch.
    A quote inside the other quote type is an ordinary character."""
    assert isinstance(in_single, bool) and isinstance(in_double, bool), f"quote_step carries the two quote states as flags and got {in_single!r} and {in_double!r} — a truthy non-flag would close the quote on the first character after it"
    assert isinstance(ch, str) and len(ch) == 1, f"quote_step advances over one character at a time and got {ch!r} of length {len(ch)} — a wider step skips the characters inside it and mis-states the quote that follows"
    if ch == "'" and not in_double:
        out_single, out_double = not in_single, in_double
    elif ch == '"' and not in_single:
        out_single, out_double = in_single, not in_double
    else:
        out_single, out_double = in_single, in_double
    assert not (out_single and out_double), f"quote_step answers with the two quote states after {ch!r} and returned ({out_single!r}, {out_double!r}) — both open at once would end the line still quoted and swallow every '#' after it"
    return (out_single, out_double)


def strip_comment(line):
    """Line-wise, quote-aware comment strip. Returns the stripped line, or
    None when nothing remains (blank line or full-line comment)."""
    assert isinstance(line, str), f"strip_comment strips one source line and was handed {line!r} of type {type(line).__name__} — a line that is not text would index its characters and report a comment that was never written"
    in_single = in_double = False
    out = None
    for i, ch in enumerate(line):
        in_single, in_double = quote_step(in_single, in_double, ch)
        if ch == "#" and not in_single and not in_double:
            left = line[:i].rstrip()
            out = left if left.strip() else None
            break
    else:
        out = line.rstrip() if line.strip() else None
    assert out is None or line.startswith(out), f"strip_comment drops text from the end of the line it was handed, and of {line!r} it returned {out!r} — a result that is not a prefix of the line would carry code the module never wrote"
    return out


def strip_lines(text):
    """[(lineno, stripped_line)] — 1-based original numbering kept so a
    collision refusal can name both definitions exactly. Leading whitespace
    is PRESERVED: the definition regex's ^ anchors at column 0, so a nested,
    indented definition (a helper inside another function body) is not a
    module function — the prescribed baseline at 19f6341 counts only
    column-0 definitions (providerkeys 569 LOC / 8 fns → budget 72)."""
    assert isinstance(text, str), f"strip_lines numbers the lines of one module's source and was handed {text!r} of type {type(text).__name__} — a module that is not text enumerates nothing, and the module would be reported with no functions at all"
    lines = text.splitlines()
    out = []
    for lineno, line in enumerate(lines, 1):
        stripped = strip_comment(line)
        if stripped is not None:
            out.append((lineno, stripped))
    assert all(isinstance(lineno, int) and 1 <= lineno <= len(lines) for lineno, _ in out), f"the {len(out)} lines strip_lines kept are numbered against the {len(lines)} lines of the module it was handed, and {[lineno for lineno, _ in out if not 1 <= lineno <= len(lines)]} is outside them — a wrong number sends a name-collision refusal at the wrong line"
    return out


def strip_quotes(token):
    assert isinstance(token, str), f"strip_quotes opens one 'source' line's path token and was handed {token!r} of type {type(token).__name__} — slicing a token that is not text resolves a path that was never a path"
    out = token[1:-1] if len(token) >= 2 and token[0] == token[-1] and token[0] in "\"'" else token
    assert out == token or out == token[1:-1], f"strip_quotes takes at most the surrounding quote pair off {token!r} and returned {out!r}, which is neither {token!r} nor its inside — the token would resolve to a module path that does not exist"
    return out
