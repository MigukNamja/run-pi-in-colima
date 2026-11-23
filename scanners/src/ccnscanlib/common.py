"""The census's shared mechanics and its refusals.

THE NUMBER. CCN = 1 + decision points, and a decision point is exactly:

  if · else-if (the `if`) · for · while · until · case (one per pattern
  branch, so a fallthrough pair counts twice) · catch · && · || · ?? · ?:
  (a ternary) · and, inside a bash `[[ … ]]`, the `-a` / `-o` operators.

LENGTH. The function's extent in source lines, signature through the closing
brace. Explicitly NOT counted: nesting depth, parameter count, token count,
`else` on its own, `default:` in a switch, `finally`, nesting of any kind.

NEVER GUESS. A body whose extent cannot be found fails loudly with the path and
line that defeated the scanner. An unreported function would read as a small
one, which is the bug this ticket exists to kill (#136: never guess).
"""

import sys


def die(message):
    print(f"ERROR: {message}", file=sys.stderr)
    sys.exit(2)


def prefix_sums(values):
    out = [0]
    for value in values:
        out.append(out[-1] + value)
    return out


def range_count(prefix, start, end):
    return prefix[end + 1] - prefix[start]


def brace_map(path, toks):
    opens = []
    pairs = {}
    for index, (kind, text, line) in enumerate(toks):
        if kind != "punct":
            continue
        if text == "{":
            opens.append(index)
        elif text == "}":
            if not opens:
                die(f"{path}:{line}: a '}}' with no matching '{{' — refusing to guess a body")
            pairs[opens.pop()] = index
    if opens:
        line = toks[opens[0]][2]
        die(f"{path}:{line}: a '{{' with no matching '}}' — refusing to guess a body")
    return pairs


def match_paren(path, toks, open_index):
    depth = 0
    for index in range(open_index, len(toks)):
        text = toks[index][1]
        if text == "(":
            depth += 1
        elif text == ")":
            depth -= 1
            if depth == 0:
                return index
    die(f"{path}:{toks[open_index][2]}: an unclosed '(' — refusing to guess a body")


def match_paren_back(path, toks, close_index):
    depth = 0
    for index in range(close_index, -1, -1):
        text = toks[index][1]
        if text == ")":
            depth += 1
        elif text == "(":
            depth -= 1
            if depth == 0:
                return index
    die(f"{path}:{toks[close_index][2]}: an unclosed ')' — refusing to guess a body")


def record(path, toks, prefix, start, end, name):
    ccn = 1 + range_count(prefix, start, end)
    return {
        "path": path,
        "line": toks[start][2],
        "name": name,
        "ccn": ccn,
        "lines": toks[end][2] - toks[start][2] + 1,
    }
