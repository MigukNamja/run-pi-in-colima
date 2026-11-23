"""The Python census: a keyword counter over quote-and-comment-masked lines.

`.py` is not tokenized — comments and string literals are blanked first (a
`#` starts a comment only outside a string; a triple quote spans lines; a
single-quoted string may not cross a newline), the mask is expanded to spaces,
and decisions are the keyword hits per masked line: if/elif/for/while/except
plus `and`/`or`. `else`, `try` and `finally` are not decisions. The extent is
the signature line through the last line indented deeper than the `def`.
"""

import re

from ccnscanlib.common import die, prefix_sums, range_count

PY_FUNC_RE = re.compile(r"^([ \t]*)(?:async[ \t]+)?def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(")
PY_DECISION_RE = re.compile(r"\b(if|elif|for|while|except|and|or)\b")


def blank(chars, start, stop):
    for index in range(start, stop):
        if chars[index] != "\n":
            chars[index] = " "


def python_mask(path, text):
    chars = list(text)
    n = len(text)
    index = 0
    while index < n:
        ch = text[index]
        if ch == "#":
            stop = text.find("\n", index)
            stop = n if stop < 0 else stop
            blank(chars, index, stop)
            index = stop
        elif ch in "'\"":
            index = python_string(path, text, chars, index, ch)
        else:
            index += 1
    return "".join(chars)


def python_string(path, text, chars, start, quote):
    n = len(text)
    delim = quote * 3 if text.startswith(quote * 3, start) else quote
    index = start + len(delim)
    while index < n:
        if text.startswith(delim, index):
            index += len(delim)
            break
        if text[index] == "\\":
            index += 2
            continue
        if text[index] == "\n" and len(delim) == 1:
            die(f"{path}: a single-quoted string runs past the end of its line")
        index += 1
    else:
        die(f"{path}: unterminated {delim} string")
    blank(chars, start, min(index, n))
    return min(index, n)


def line_indent(line):
    return len(line) - len(line.lstrip())


def python_extent(lines, index, indent):
    end = index
    for j in range(index + 1, len(lines)):
        line = lines[j]
        if not line.strip():
            continue
        if line_indent(line) <= indent:
            return end
        end = j
    return end


def python_functions(path, text):
    masked = python_mask(path, text).expandtabs(8)
    lines = masked.splitlines()
    prefix = prefix_sums([len(PY_DECISION_RE.findall(line)) for line in lines])
    found = []
    for index, line in enumerate(lines):
        match = PY_FUNC_RE.match(line)
        if not match:
            continue
        end = python_extent(lines, index, len(match.group(1)))
        found.append(
            {
                "path": path,
                "line": index + 1,
                "name": match.group(2),
                "ccn": 1 + range_count(prefix, index, end),
                "lines": end - index + 1,
            }
        )
    return found
