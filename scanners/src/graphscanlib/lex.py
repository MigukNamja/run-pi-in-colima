"""Shared primitives: the loud failure, the pinned regexes, the quote-aware
line stripper. Everything downstream imports from here; nothing here imports
from the package."""

import re
import sys

FUNC_DEF_RE = re.compile(r"^([a-z][a-z0-9]*_[a-z0-9_]+)\s*\(\)")
SOURCE_RE = re.compile(r"^\s*source\s+(\S+)")
GIT_HASH_RE = re.compile(r"^[0-9a-f]{7,40}$")


def die(message):
    print(f"ERROR: {message}", file=sys.stderr)
    sys.exit(1)


def quote_step(in_single, in_double, ch):
    """The quote-state machine: returns (in_single, in_double) after ch.
    A quote inside the other quote type is an ordinary character."""
    if ch == "'" and not in_double:
        return (not in_single, in_double)
    if ch == '"' and not in_single:
        return (in_single, not in_double)
    return (in_single, in_double)


def strip_comment(line):
    """Line-wise, quote-aware comment strip. Returns the stripped line, or
    None when nothing remains (blank line or full-line comment)."""
    in_single = in_double = False
    for i, ch in enumerate(line):
        in_single, in_double = quote_step(in_single, in_double, ch)
        if ch == "#" and not in_single and not in_double:
            left = line[:i].rstrip()
            return left if left.strip() else None
    return line.rstrip() if line.strip() else None


def strip_lines(text):
    """[(lineno, stripped_line)] — 1-based original numbering kept so a
    collision refusal can name both definitions exactly. Leading whitespace
    is PRESERVED: the definition regex's ^ anchors at column 0, so a nested,
    indented definition (a helper inside another function body) is not a
    module function — the prescribed baseline at 19f6341 counts only
    column-0 definitions (providerkeys 569 LOC / 8 fns → budget 72)."""
    out = []
    for lineno, line in enumerate(text.splitlines(), 1):
        stripped = strip_comment(line)
        if stripped is not None:
            out.append((lineno, stripped))
    return out


def strip_quotes(token):
    if len(token) >= 2 and token[0] == token[-1] and token[0] in "\"'":
        return token[1:-1]
    return token
