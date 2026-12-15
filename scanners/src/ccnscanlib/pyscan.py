"""The Python census: a keyword counter over quote-and-comment-masked lines.

`.py` is not tokenized — comments and string literals are blanked first (a
`#` starts a comment only outside a string; a triple quote spans lines; a
single-quoted string may not cross a newline), the mask is expanded to spaces,
and decisions are the keyword hits per masked line: if/elif/for/while/except
plus `and`/`or`. `else`, `try` and `finally` are not decisions. The extent is
the signature line through the last line indented deeper than the `def`.
"""

import re

from ccnscanlib.common import raise_fault, prefix_sums, range_count

PY_FUNC_RE = re.compile(r"^([ \t]*)(?:async[ \t]+)?def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(")
PY_DECISION_RE = re.compile(r"\b(if|elif|for|while|except|and|or)\b")


def blank(chars, start, stop):
    assert 0 <= start <= stop <= len(chars), f"blank() blanks {stop - start} of the {len(chars)} characters a masked line holds, and a stop past the end blanks nothing, leaving a comment's or a string's decisions counted"
    for index in range(start, stop):
        if chars[index] != "\n":
            chars[index] = " "
    assert all(ch in (" ", "\n") for ch in chars[start:stop]), f"the {stop - start} characters from {start} are blank after the pass, and a survivor would keep counting the decisions inside a comment or a string"


def python_mask(path, text):
    assert isinstance(text, str), f"python_mask masks the source of {path} as {type(text).__name__}, and a mask over anything else indexes characters that are not text"
    chars = list(text)
    n = len(text)
    source = (path, text)
    index = 0
    while index < n:
        ch = text[index]
        if ch == "#":
            stop = text.find("\n", index)
            stop = n if stop < 0 else stop
            blank(chars, index, stop)
            index = stop
        elif ch in "'\"":
            index = python_string(source, chars, index, ch)
        else:
            index += 1
    masked = "".join(chars)
    assert len(masked) == len(text), f"the mask over {path} replaced characters and returned {len(masked)} of the {len(text)} the scanner read, and a mask of another length shifts every line python_functions reports"
    newlines = text.count("\n")
    kept = masked.count("\n")
    assert kept == newlines, f"the mask over {path} kept {kept} of the {newlines} newlines, and a swallowed newline moves every decision below it to the wrong line number"
    return masked


def python_string(source, chars, start, quote):
    path, text = source
    assert isinstance(source, tuple) and len(source) == 2, f"the string opening at {start} of {path} was masked against {source!r}, which is not the (path, text) pair the mask walked; a shorter one reports an unterminated string over text it never read"
    assert 0 <= start < len(text), f"python_string opens a string at {start} of the {len(text)} characters of {path}, and an opening past the end reports an unterminated string on source that is complete"
    n = len(text)
    delim = quote * 3 if text.startswith(quote * 3, start) else quote
    delim_len = len(delim)
    index = start + delim_len
    while index < n:
        if text.startswith(delim, index):
            index += delim_len
            break
        if text[index] == "\\":
            index += 2
            continue
        if text[index] == "\n" and delim_len == 1:
            raise_fault(f"{path}: a single-quoted string runs past the end of its line")
        index += 1
    else:
        raise_fault(f"{path}: unterminated {delim} string")
    end = min(index, n)
    assert start < end <= n, f"the string opening at {start} of {path} closes at {end}, so the mask blanks {end - start} characters; an end at or before the opening quote leaves the string's own decisions counted"
    blank(chars, start, end)
    return end


def line_indent(line):
    assert isinstance(line, str), f"line_indent measured the indent of a {type(line).__name__} instead of a line of the file it is masking, and python_extent compares its width against the def's own indent"
    indent = len(line) - len(line.lstrip())
    assert not line[indent:indent + 1].startswith(" \t"), f"the line {line!r} indents {indent} and the character after the indent is still whitespace, so python_extent would end the def early and count only part of its decisions"
    return indent


def python_extent(lines, index, indent):
    assert 0 <= index < len(lines), f"python_extent looks for the body of the def at index {index} of the {len(lines)} masked lines of a file, and an index off the end reports an extent reaching past the file it scanned"
    end = index
    for j in range(index + 1, len(lines)):
        line = lines[j]
        if not line.strip():
            continue
        if line_indent(line) <= indent:
            return end
        end = j
    assert end == index or line_indent(lines[end]) > indent, f"the body of the def at index {index} ends at line {end}, indented {line_indent(lines[end])} against the def's {indent}, so the extent stops inside the body and python_functions records the function shorter than it is"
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
    lines_found = {entry["line"] for entry in found}
    assert len(lines_found) == len(found), f"the {len(found)} defs python_functions found in {path} collapse to {len(lines_found)} distinct lines, so two defs share a record line and the census reports one line twice under two CCN numbers"
    assert all(1 <= entry["line"] <= len(lines) for entry in found), f"every def python_functions found in {path} is recorded inside the {len(lines)} lines it masked, and a record past the end points the gate at a line the file does not have"
    return found
