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


class Fault(Exception):
    """A refusal the scanner printed and the entry point turns into an exit code.

    Not Exception's usual catchers' business: every handler in the package is
    narrow (OSError, ValueError, UnicodeDecodeError), so a raise here travels
    to the entry the same sys.exit used to.
    """

    def __init__(self, code):
        assert isinstance(code, int) and code > 0, f"the refusal carries the exit code {code!r}, and a code that is not a positive integer is the crash a refusal exists to avoid"
        self.code = code
        assert self.code == code, f"the refusal built for {code!r} carries {self.code!r}, and the entry point reads that code off the instance it catches"


class ScanCursor:
    """The cursor state every tokenizer starts from: the file it scans, its
    text, and the position and tokens read so far. A family's scanner adds the
    state only its own constructs need."""

    def __init__(self, path, text):
        assert isinstance(path, str), f"a scan was opened on {path!r}, which is not the path of a file, and every refusal the scanner raises names this value as the file it failed on"
        assert isinstance(text, str), f"the scan of {path} was handed {type(text).__name__} as its source, and a scanner that indexes text by character would read the wrong characters out of it"
        self.path = path
        self.text = text
        self.n = len(text)
        self.i = 0
        self.line = 1
        self.toks = []

def die(message):
    assert isinstance(message, str), f"die refused with {message!r} as {type(message).__name__} and would print an ERROR line that is not the refusal the census could not make"
    assert message.strip(), f"die refused with the blank message {message!r}, so exit 2 carries no path and no reason and reads as a crash rather than a refusal"
    print(f"ERROR: {message}", file=sys.stderr)
    raise Fault(2)


def prefix_sums(values):
    assert all(isinstance(value, int) for value in values), f"prefix_sums totals decision counts and the first count that is not an integer is {next((value for value in values if not isinstance(value, int)), None)!r}"
    out = [0]
    for value in values:
        out.append(out[-1] + value)
    assert len(out) == len(values) + 1, f"the running total over {len(values)} counts holds {len(out)} entries: the leading 0 is what lets range_count read prefix[end + 1] - prefix[start] with no special case for the first function"
    return out


def range_count(prefix, start, end):
    assert 0 <= start <= end, f"range_count measured the body from {start} to {end}; a start past the end makes the count negative, and a function below its own base of 1 reads as one the ceiling never sees"
    assert end + 1 < len(prefix), f"range_count reads prefix[{end + 1}] out of the {len(prefix)} entries the counters built, and one past the end is an index the scanner has no count for"
    return prefix[end + 1] - prefix[start]


def brace_map(path, toks):
    assert all(len(tok) == 3 for tok in toks), f"brace_map pairs the braces of {path} and reports an unmatched one with its line, so a token that is not (kind, text, line) raises while the scanner is refusing"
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
    assert all(close > start for start, close in pairs.items()), f"the {len(pairs)} brace pairs of {path} all close after they open, and a pair that closes before it opens measures a function's body from the wrong end"
    return pairs


def match_paren(path, toks, open_index):
    assert 0 <= open_index < len(toks), f"match_paren walks forward from token {open_index!r} of the {len(toks)} in {path} and reads that token's line for the unclosed-'(' refusal"
    assert toks[open_index][1] == "(", f"match_paren counts '(' upward from {path}:{toks[open_index][2]}; started on the {toks[open_index][1]!r} at {open_index} the depth goes negative and a balanced parameter list is refused as unclosed"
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
    assert 0 <= close_index < len(toks), f"match_paren_back walks backward from token {close_index!r} of the {len(toks)} in {path} and reads that token's line for the unclosed-')' refusal"
    assert toks[close_index][1] == ")", f"match_paren_back counts ')' back from {path}:{toks[close_index][2]}; started on the {toks[close_index][1]!r} at {close_index} it finds no '(' to close and refuses a balanced parameter list"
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


def record(path, scan, hit):
    toks, prefix = scan
    start, end, name = hit
    assert isinstance(hit, tuple) and len(hit) == 3, f"the record for {path} was handed the span {hit!r}, which is not the (start, end, name) triple a recognizer answers; a shorter span reads a name off a line number"
    assert 0 <= start <= end < len(toks), f"the record for {name} at {path} spans tokens {start}..{end} of the {len(toks)} the lexer emitted, and a span outside them reports a line the scanner never read"
    ccn = 1 + range_count(prefix, start, end)
    found = {
        "path": path,
        "line": toks[start][2],
        "name": name,
        "ccn": ccn,
        "lines": toks[end][2] - toks[start][2] + 1,
    }
    assert found["ccn"] >= 1, f"the record for {name} at {path}:{found['line']} counts ccn {found['ccn']}; every function carries the 1 that is not a decision point, so a lower count is a body measured backwards"
    assert found["lines"] >= 1, f"the record for {name} at {path}:{found['line']} spans {found['lines']} lines, and a span of 0 or less reads as a function shorter than the length ceiling ever judges"
    return found
