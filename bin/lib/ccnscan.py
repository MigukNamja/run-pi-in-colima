#!/usr/bin/env python3
"""ccnscan — the per-function complexity census (issue #622).

Nothing else in this repo measures a *function*: the complexity gate reads the
module graph (bin/lib/graphscan.py, rules A1-A4) and never looks inside a body;
repowise's ratchet reports severity markers on changed files, not counts. This
scanner is the one measurement, owned here, stdlib only, and — until #626 wires
it — it refuses nothing.

THE NUMBER. CCN = 1 + decision points, and a decision point is exactly:

  if · else-if (the `if`) · for · while · until · case (one per pattern
  branch, so a fallthrough pair counts twice) · catch · && · || · ?? · ?:
  (a ternary) · and, inside a bash `[[ … ]]`, the `-a` / `-o` operators.

LENGTH. The function's extent in source lines, signature through the closing
brace. Explicitly NOT counted: nesting depth, parameter count, token count,
`else` on its own, `default:` in a switch, `finally`, nesting of any kind.

LANGUAGES. `.mjs .cjs .js .ts .mts` through one JS-family tokenizer (strings,
regex literals, template literals with their `${…}` expressions, and comments
are lexed, never pattern-matched); `.sh` through one bash tokenizer (`$()`,
`${…}`, `$((…))`, heredoc bodies, quotes and comments are opaque); `.py`
through a keyword counter over quote-and-comment-masked lines.

OPAQUE BY CHOICE. A template's literal text and a command substitution's body
are text, not statements: decisions inside a `$( … )` are not counted, and a
brace inside either cannot close a body. Both are corpus cases, because both
are exactly what a brace-counting probe gets wrong (and did: a three-line
logging function read CCN 66 in the throwaway probe #622 was filed from).

FUNCTION LENGTH (#658, ADR-0055's second amendment). The ceiling is 50 lines,
and while the cleave wave is in flight it is enforced through a shrink-only
ratchet: `.functionlength-baseline.json` records how many functions the
landing tree carried over the length ceiling (`{"total": N}`), a scan refuses
only when that count rises past the record, and `--rebaseline-functions`
lowers it as the wave pays the debt down — a raise needs the explicit
`--rebaseline-functions --reset --grew-because "<why>"` pair, exactly as the
file baseline does (ADR-0059 decision 4, ADR-0061). The count, not a
per-function list: a function's identity is not stable across the split that
pays it down, so an entry keyed on a name or a line would go stale on the very
landing it exists to record. CCN 10 is never ratcheted: a function over it is
refused whatever the record says, so the interim count can only ever hold
length debt. A baseline that is missing is not a refusal while
the tree is clean — there is no debt for it to hold — and it is a refusal of
the scan (exit 2), never a pass, when functions are over the ceiling and no
total records them. The baseline is temporary by ruling: it is deleted, and
the ceiling goes absolute, before #641 closes.

FILE LENGTH (--files, issue #657, ADR-0059). The same walk also judges whole
files: `.mjs .cjs .js .ts .mts .sh .py .awk .tpl` at a 150-line ceiling, JSON
data at 400 (package-lock.json and the complexity baseline are excluded by
name — generated, never edited), plus the extensionless scripts under
`.githooks/`, which a suffix walk would miss. Lines are physical (count of
`splitlines`); no lexical reading at all — a file's length is text. A file
over its kind's ceiling with no baseline entry is refused absolutely; a file
recorded in `.filelength-baseline.json` is refused only for growing past its
recorded length (the shrink-only ratchet of ADR-0059 decision 4: entries are
written by `--rebaseline`, a rebaseline refuses to raise the recorded total
without the explicit `--reset --grew-because "<why>"` pair, which prints every
entry it raises, and an entry is dropped when its file reaches the ceiling or
is deleted).
`--fail` exits 1 naming an offender `path lines=N ceiling=150` (or
`ceiling=400`, or `recorded=N`); exit 2 is reserved for a missing, unparsable
or stale baseline and an unreadable file.

EXCLUSIONS, named here and pinned in test/ccnscan.test.mjs:
  node_modules/ · tmp/ · coverage/ · .git/ · .scratch/ · dist/ ·
  .venv/ · __pycache__/ · vito/front-end/ (vendored) · test/fixtures/ ·
  .sandcastle/ (provisioned output, ADR-0003 — it carries rendered copies of
  afk-run/src, herdr/src, credential-proxy/src, vmguard/src and tui-run/src,
  byte-identical to their sources and refused on drift by
  test/servicefolder.test.mjs; editing one is never the fix, so counting one
  would double-count the tree).

OUTPUT. `path:line function ccn=N lines=M`, worst first, plus --json — and a
census line whose two counts are never merged, because they mean different
things: `files=… functions=… ccn-over=K length-over=L recorded=M`. K is judged
absolutely and M never covers it; L is judged against M. Exit 0 in
report-only mode whatever it finds; `--fail` exits 1 when any function is over
either ceiling or the length over-count rises past the recorded total, naming
every offender; 2 when the scanner cannot do its job, or when functions are
over the length ceiling and no baseline records them.

NEVER GUESS. A body whose extent cannot be found fails loudly with the path and
line that defeated the scanner. An unreported function would read as a small
one, which is the bug this ticket exists to kill (#136: never guess).
"""

import argparse
import json
import os
import re
import sys
from pathlib import Path, PurePosixPath

CCN_CEILING = 10
LINES_CEILING = 50

JS_SUFFIXES = (".mjs", ".cjs", ".js", ".ts", ".mts")
SKIP_DIR_NAMES = frozenset(
    {
        ".git",
        "node_modules",
        "tmp",
        "coverage",
        ".scratch",
        ".sandcastle",
        "dist",
        ".venv",
        "__pycache__",
        ".repowise",
        ".repowise-workspace",
    }
)
SKIP_PREFIXES = ("vito/front-end", "test/fixtures")

JS_OPS = sorted(
    {
        "...",
        "===",
        "!==",
        "**=",
        "&&=",
        "||=",
        "??=",
        "=>",
        "==",
        "!=",
        "<=",
        ">=",
        "&&",
        "||",
        "??",
        "?.",
        "++",
        "--",
        "+=",
        "-=",
        "*=",
        "/=",
        "%=",
        "&=",
        "|=",
        "^=",
        "<<",
        ">>",
        "**",
        "?",
        ":",
        "=",
        "+",
        "-",
        "*",
        "/",
        "%",
        "<",
        ">",
        "!",
        "~",
        "^",
        "&",
        "|",
        ".",
    },
    key=len,
    reverse=True,
)
JS_PUNCT = "{}()[];,"
JS_REGEX_AFTER_WORDS = frozenset(
    {"return", "typeof", "case", "in", "of", "new", "delete", "void", "instanceof", "yield", "await", "else", "do", "throw"}
)
JS_REGEX_AFTER_PUNCT = frozenset("([{,;}")
JS_RESERVED = frozenset(
    """if else for while do switch case default break continue return throw try catch finally new
    delete typeof instanceof in of void yield await class extends super this import export from as
    function var let const static debugger with""".split()
)
JS_DECISIONS_WORD = frozenset({"if", "for", "while", "catch", "case"})
JS_DECISIONS_OP = frozenset({"&&", "||", "??", "?"})
JS_METHOD_PREV = frozenset({"{", ",", ";", "}", "async", "static", "get", "set"})

BASH_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.:-]*$")
BASH_DECISIONS_WORD = frozenset({"if", "elif", "for", "while", "until"})
BASH_DECISIONS_OP = frozenset({"&&", "||"})
BASH_WORD_DELIMS = frozenset(" \t\r\n|&;()<>{}[]'\"`\\")
BASH_OPS = (";;&", ";;", ";&", "&&", "||", ">>", "<<-", "<<", "|", "&", ";", "(", ")", "{", "}", "<", ">", "[", "]")
BASH_RESERVED = frozenset(
    """if elif else then do done while until for case esac in function select time until
    until coproc""".split()
)
BASH_CASE_ENDS = (";;", ";&", ";;&")
BASH_DB_OPERATORS = ("-a", "-o")
BASH_CASE_PREV = frozenset({";", ";;", ";&", ";;&", "&&", "||", "|", "&", "then", "do", "else", "{", "(", "}"})

PY_FUNC_RE = re.compile(r"^([ \t]*)(?:async[ \t]+)?def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(")
PY_DECISION_RE = re.compile(r"\b(if|elif|for|while|except|and|or)\b")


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


class JsLexer:
    """One JS-family tokenizer: (kind, text, line) with kind in
    word/op/punct/string/regex/template. Strings, regex literals and template
    text never reach the counting pass, so a brace inside one cannot close a
    body and a `?` inside one cannot count as a decision."""

    def __init__(self, path, text):
        self.path = path
        self.text = text
        self.n = len(text)
        self.i = 0
        self.line = 1
        self.toks = []
        self.prev = None

    def fail(self, message):
        die(f"{self.path}:{self.line}: {message}")

    def emit(self, kind, text):
        token = (kind, text, self.line)
        self.toks.append(token)
        self.prev = token

    def run(self):
        self.code(stop_at_brace=False)
        return self.toks

    def code(self, stop_at_brace):
        depth = 0
        while self.i < self.n:
            ch = self.text[self.i]
            if ch in "{}" and stop_at_brace:
                depth = self.nested_brace(ch, depth)
                if depth is None:
                    return
                continue
            self.lexeme(ch)
        if stop_at_brace:
            self.fail("unterminated `${` expression inside a template literal")

    def nested_brace(self, ch, depth):
        if ch == "{":
            self.emit("punct", "{")
            self.i += 1
            return depth + 1
        if depth == 0:
            self.i += 1
            return None
        self.emit("punct", "}")
        self.i += 1
        return depth - 1

    def lexeme(self, ch):
        if ch == "\n":
            self.line += 1
            self.i += 1
        elif ch in " \t\r":
            self.i += 1
        elif self.text.startswith("//", self.i):
            self.line_comment()
        elif self.text.startswith("/*", self.i):
            self.block_comment()
        elif ch in "'\"":
            self.string(ch)
        elif ch == "`":
            self.template()
        elif ch == "/" and self.regex_allowed():
            self.regex()
        else:
            self.word_or_op()

    def line_comment(self):
        end = self.text.find("\n", self.i)
        self.i = self.n if end < 0 else end

    def block_comment(self):
        end = self.text.find("*/", self.i + 2)
        if end < 0:
            self.fail("unterminated block comment")
        self.line += self.text.count("\n", self.i, end)
        self.i = end + 2

    def string(self, quote):
        i = self.i + 1
        while i < self.n:
            ch = self.text[i]
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                self.i = i + 1
                self.emit("string", quote)
                return
            if ch == "\n":
                self.line += 1
            i += 1
        self.fail("unterminated string literal")

    def template(self):
        i = self.i + 1
        while i < self.n:
            ch = self.text[i]
            if ch == "\\":
                i += 2
                continue
            if ch == "`":
                self.i = i + 1
                self.emit("template", "`")
                return
            if ch == "\n":
                self.line += 1
                i += 1
                continue
            if ch == "$" and i + 1 < self.n and self.text[i + 1] == "{":
                self.i = i + 2
                self.code(stop_at_brace=True)
                i = self.i
                continue
            i += 1
        self.i = self.n
        self.fail("unterminated template literal")

    def regex_allowed(self):
        if self.prev is None:
            return True
        kind, text, _line = self.prev
        if kind == "word":
            return text in JS_REGEX_AFTER_WORDS
        if kind == "op":
            return text not in ("++", "--")
        if kind == "punct":
            return text in JS_REGEX_AFTER_PUNCT
        return False

    def regex(self):
        i = self.i + 1
        in_class = False
        while i < self.n:
            ch = self.text[i]
            if ch == "\\":
                i += 2
                continue
            if ch == "\n":
                self.fail("a newline inside a regular-expression literal")
            if ch in "[]":
                in_class = ch == "["
                i += 1
                continue
            if ch == "/" and not in_class:
                self.i = self.regex_flags(i + 1)
                self.emit("regex", "/")
                return
            i += 1
        self.fail("unterminated regular-expression literal")

    def regex_flags(self, i):
        while i < self.n and (self.text[i].isalnum() or self.text[i] in "_$"):
            i += 1
        return i

    def word_or_op(self):
        ch = self.text[self.i]
        if ch.isalnum() or ch in "_$":
            j = self.i
            while j < self.n and (self.text[j].isalnum() or self.text[j] in "_$"):
                j += 1
            self.emit("word", self.text[self.i : j])
            self.i = j
            return
        for op in JS_OPS:
            if self.text.startswith(op, self.i):
                self.emit("op", op)
                self.i += len(op)
                return
        self.emit("punct", ch)
        self.i += 1


class BashLexer:
    """One bash tokenizer: (kind, text, line) with kind in
    word/op/punct/string/heredoc. A comment starts only at a token boundary
    (so `foo#bar` and a quoted `"#"` stay words), `$( … )`, `${ … }`,
    `$(( … ))` and backticks are skipped whole, and a heredoc body is one
    opaque token — the three constructs a naive brace counter mistakes for
    code."""

    def __init__(self, path, text):
        self.path = path
        self.text = text
        self.n = len(text)
        self.i = 0
        self.line = 1
        self.toks = []
        self.heredocs = []

    def fail(self, message):
        die(f"{self.path}:{self.line}: {message}")

    def emit(self, kind, text):
        self.toks.append((kind, text, self.line))

    def run(self):
        while self.i < self.n:
            self.step()
        return self.toks

    def step(self):
        ch = self.text[self.i]
        if ch == "\n":
            self.line += 1
            self.i += 1
            self.drain_heredocs()
        elif ch in " \t\r":
            self.i += 1
        elif ch == "\\":
            self.escape()
        elif ch == "#":
            self.comment()
        elif ch in "'\"":
            self.string_token()
        elif self.opaque_start():
            self.opaque_token()
        elif ch == "<":
            self.redirect()
        else:
            self.word_or_op()

    def escape(self):
        if self.text.startswith("\n", self.i + 1):
            self.line += 1
            self.i += 2
            return
        self.word()

    def comment(self):
        end = self.text.find("\n", self.i)
        self.i = self.n if end < 0 else end

    def opaque_start(self):
        return (
            self.text[self.i] == "`"
            or self.text.startswith("$(", self.i)
            or self.text.startswith("${", self.i)
        )

    def redirect(self):
        if self.text.startswith("<<<", self.i):
            self.emit("punct", "<<<")
            self.i += 3
            return
        if self.text.startswith("<<", self.i):
            self.heredoc_intro()
            return
        self.word_or_op()

    def word(self):
        start = self.i
        while self.i < self.n:
            ch = self.text[self.i]
            if ch == "\\":
                self.i += 2
                continue
            if ch in BASH_WORD_DELIMS:
                break
            self.i += 1
        self.i = min(self.i, self.n)
        self.emit("word", self.text[start : self.i])

    def word_or_op(self):
        if self.text[self.i] not in BASH_WORD_DELIMS:
            self.word()
            return
        for op in BASH_OPS:
            if self.text.startswith(op, self.i):
                self.emit("punct", op)
                self.i += len(op)
                return
        self.emit("punct", self.text[self.i])
        self.i += 1

    def string_token(self):
        start = self.i
        end = self.skip_quotes(start)
        self.line += self.text.count("\n", start, end)
        self.i = end
        self.emit("string", self.text[start])

    def opaque_token(self):
        start = self.i
        end = self.skip_backticks(start) if self.text[start] == "`" else self.skip_dollar(start)
        self.line += self.text.count("\n", start, end)
        self.i = end
        self.emit("string", self.text[start])

    def skip_quotes(self, start):
        if self.text[start] == "'":
            end = self.text.find("'", start + 1)
            if end < 0:
                self.fail("unterminated single-quoted string")
            return end + 1
        return self.skip_double(start)

    def skip_double(self, start):
        i = start + 1
        while i < self.n:
            ch = self.text[i]
            if ch == "\\":
                i += 2
            elif ch == '"':
                return i + 1
            elif ch == "`":
                i = self.skip_backticks(i)
            elif self.text.startswith("$(", i) or self.text.startswith("${", i):
                i = self.skip_dollar(i)
            else:
                i += 1
        self.fail("unterminated double-quoted string")

    def skip_backticks(self, start):
        i = start + 1
        while i < self.n:
            if self.text[i] == "\\":
                i += 2
            elif self.text[i] == "`":
                return i + 1
            else:
                i += 1
        self.fail("unterminated backtick substitution")

    def skip_dollar(self, start):
        closer = "}" if self.text[start + 1] == "{" else ")"
        depth = 1
        i = start + 2
        while i < self.n:
            ch = self.text[i]
            if ch == "\\":
                i += 2
            elif ch in "'\"":
                i = self.skip_quotes(i)
            elif ch == self.text[start + 1]:
                depth += 1
                i += 1
            elif ch == closer:
                depth -= 1
                i += 1
                if depth == 0:
                    return i
            else:
                i += 1
        self.fail(f"unterminated `${{` or `$(` — no closing `{closer}`")

    def heredoc_intro(self):
        start = self.i
        i, strip_tabs = self.heredoc_operator(self.i + 2)
        i, quoting = self.heredoc_quote(i)
        j = self.heredoc_delim_end(i)
        delim = self.text[i:j]
        if quoting and j < self.n and self.text[j] == quoting:
            j += 1
        if not delim:
            self.fail("a heredoc operator with no delimiter")
        self.heredocs.append((delim, strip_tabs, self.line))
        self.emit("punct", self.text[start:j])
        self.i = j

    def heredoc_operator(self, i):
        if i < self.n and self.text[i] == "-":
            return (i + 1, True)
        return (i, False)

    def heredoc_quote(self, i):
        while i < self.n and self.text[i] in " \t":
            i += 1
        if i >= self.n or self.text[i] not in "'\"":
            return (i, None)
        return (i + 1, self.text[i])

    def heredoc_delim_end(self, i):
        j = i
        while j < self.n and self.text[j] not in " \t\r\n;|&<>()\"'":
            j += 1
        return j

    def drain_heredocs(self):
        for delim, strip_tabs, start_line in list(self.heredocs):
            self.heredocs.remove((delim, strip_tabs, start_line))
            self.skip_heredoc_body(delim, strip_tabs, start_line)

    def skip_heredoc_body(self, delim, strip_tabs, start_line):
        while self.i < self.n:
            end = self.text.find("\n", self.i)
            stop = self.n if end < 0 else end
            line = self.text[self.i : stop]
            candidate = line.lstrip("\t") if strip_tabs else line
            self.i = self.n if end < 0 else end + 1
            if end >= 0:
                self.line += 1
            if candidate == delim:
                self.emit("heredoc", delim)
                return
        self.fail(f"heredoc `{delim}` opened at line {start_line} is never closed")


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


def js_decisions(toks):
    out = []
    for kind, text, _line in toks:
        if kind == "word":
            out.append(1 if text in JS_DECISIONS_WORD else 0)
        elif kind == "op":
            out.append(1 if text in JS_DECISIONS_OP else 0)
        else:
            out.append(0)
    return out


def js_decl(path, toks, index, pairs):
    j = index + 1
    if j < len(toks) and toks[j][1] == "*":
        j += 1
    name, j = js_decl_name(toks, index, j)
    if j >= len(toks) or toks[j][1] != "(":
        die(f"{path}:{toks[index][2]}: 'function' is not followed by a parameter list — refusing to guess")
    close = match_paren(path, toks, j)
    k = close + 1
    if k < len(toks) and toks[k][1] == "{":
        if k not in pairs:
            die(f"{path}:{toks[k][2]}: the body of {name} never closes — refusing to guess")
        return (index, pairs[k], name)
    return None


def js_decl_name(toks, index, j):
    if j < len(toks) and toks[j][0] == "word" and toks[j][1] not in JS_RESERVED:
        return (toks[j][1], j + 1)
    return (f"<function@{toks[index][2]}>", j)


def js_method(path, toks, index, pairs):
    if toks[index][1] in JS_RESERVED or index + 1 >= len(toks) or toks[index + 1][1] != "(":
        return None
    before = toks[index - 1][1] if index > 0 else ""
    if before in ("function", "*") or before not in JS_METHOD_PREV:
        return None
    close = match_paren(path, toks, index + 1)
    if close + 1 >= len(toks) or toks[close + 1][1] != "{":
        return None
    body = close + 1
    if body not in pairs:
        die(f"{path}:{toks[body][2]}: the body of {toks[index][1]} never closes — refusing to guess")
    return (index, pairs[body], toks[index][1])


def js_expr_end(toks, index):
    depth = 0
    last = index
    for j in range(index + 1, len(toks)):
        text = toks[j][1]
        if toks[j][0] == "punct" and text in "([{":
            depth += 1
        elif toks[j][0] == "punct" and text in ")]}":
            if depth == 0:
                return last
            depth -= 1
        elif depth == 0 and text in (";", ","):
            return last
        last = j
    return last


def js_arrow_head(path, toks, index):
    j = index - 1
    if j < 0:
        die(f"{path}:{toks[index][2]}: an '=>' with nothing before it")
    if toks[j][1] == ")":
        head = match_paren_back(path, toks, j)
        base = head - 1
    else:
        base = j - 1
    while base >= 0 and toks[base][1] == "async":
        base -= 1
    label = js_arrow_label(toks, base)
    if label is not None:
        return (base - 1, label)
    start = match_paren_back(path, toks, j) if toks[j][1] == ")" else j
    return (start, f"<arrow@{toks[start][2]}>")


def js_arrow_label(toks, base):
    if base < 1 or toks[base][0] != "op" or toks[base][1] not in ("=", ":"):
        return None
    if toks[base - 1][0] != "word":
        return None
    candidate = toks[base - 1][1]
    return None if candidate in JS_RESERVED else candidate


def js_arrow(path, toks, index, pairs):
    start, name = js_arrow_head(path, toks, index)
    k = index + 1
    if k >= len(toks):
        die(f"{path}:{toks[index][2]}: an '=>' with no body")
    if toks[k][1] == "{":
        if k not in pairs:
            die(f"{path}:{toks[k][2]}: the body of {name} never closes — refusing to guess")
        return (start, pairs[k], name)
    return (start, js_expr_end(toks, index), name)


def js_functions(path, text):
    lexer = JsLexer(path, text)
    toks = lexer.run()
    pairs = brace_map(path, toks)
    prefix = prefix_sums(js_decisions(toks))
    found = []
    seen = set()
    for index, (kind, text_, _line) in enumerate(toks):
        if kind != "word":
            continue
        hit = None
        if text_ == "function":
            hit = js_decl(path, toks, index, pairs)
        elif text_ not in JS_RESERVED:
            hit = js_method(path, toks, index, pairs)
        if hit is None or hit[1] in seen:
            continue
        seen.add(hit[1])
        found.append(record(path, toks, prefix, hit[0], hit[1], hit[2]))
    for index, (_kind, text_, _line) in enumerate(toks):
        if text_ != "=>":
            continue
        start, end, name = js_arrow(path, toks, index, pairs)
        if (start, end) in seen:
            continue
        seen.add((start, end))
        found.append(record(path, toks, prefix, start, end, name))
    return found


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
    toks = BashLexer(path, text).run()
    pairs = brace_map(path, toks)
    prefix = prefix_sums(bash_decisions(toks))
    found = []
    for index in range(len(toks)):
        hit = bash_definition(path, toks, index, pairs)
        if hit is not None:
            found.append(record(path, toks, prefix, hit[0], hit[1], hit[2]))
    return found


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


def skip_entry(rel_dir, name):
    if name in SKIP_DIR_NAMES:
        return True
    rel = name if rel_dir in ("", ".") else f"{rel_dir}/{name}"
    return any(rel == prefix or rel.startswith(prefix + "/") for prefix in SKIP_PREFIXES)


def source_files(root):
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = Path(dirpath).relative_to(root).as_posix()
        dirnames[:] = sorted(name for name in dirnames if not skip_entry(rel_dir, name))
        for name in sorted(filenames):
            if Path(name).suffix in JS_SUFFIXES or name.endswith((".sh", ".py")):
                out.append(name if rel_dir == "." else f"{rel_dir}/{name}")
    return out


def scan_file(root, rel):
    text = (root / rel).read_text(errors="strict")
    suffix = Path(rel).suffix
    if suffix in JS_SUFFIXES:
        return js_functions(rel, text)
    if suffix == ".sh":
        return bash_functions(rel, text)
    return python_functions(rel, text)


def census(root):
    files = source_files(root)
    functions = []
    for rel in files:
        functions.extend(scan_file(root, rel))
    functions.sort(key=lambda f: (-f["ccn"], -f["lines"], f["path"], f["line"]))
    return functions, files


def print_table(functions, totals, files, args, recorded=None):
    over, length_over, ccn_over = totals
    print(f"ccnscan — CCN > {args.ccn} or > {args.lines} lines; {len(files)} files scanned (--all prints every function)")
    shown = functions if args.all else over
    for entry in shown:
        print(f"{entry['path']}:{entry['line']} {entry['name']} ccn={entry['ccn']} lines={entry['lines']}")
    if not shown:
        print("(nothing over the ceiling)")
    census = f"files={len(files)} functions={len(functions)} ccn-over={len(ccn_over)} length-over={len(length_over)}"
    print(census if recorded is None else f"{census} recorded={recorded}")


FILE_LINES_CEILING = 150
DATA_LINES_CEILING = 400
FILE_CODE_SUFFIXES = (".mjs", ".cjs", ".js", ".ts", ".mts", ".sh", ".py", ".awk", ".tpl")
EXCLUDED_DATA_NAMES = frozenset({"package-lock.json", ".complexity-baseline.json"})
BASELINE_NAME = ".filelength-baseline.json"
FUNCTION_BASELINE_NAME = ".functionlength-baseline.json"


def file_kind(rel, file_ceiling, data_ceiling):
    path = PurePosixPath(rel)
    if path.suffix == "":
        if rel.startswith(".githooks/"):
            return ("code", file_ceiling)
        return None
    if path.suffix in FILE_CODE_SUFFIXES:
        return ("code", file_ceiling)
    if path.suffix == ".json" and path.name not in EXCLUDED_DATA_NAMES:
        return ("data", data_ceiling)
    return None


def file_targets(root, file_ceiling, data_ceiling):
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = Path(dirpath).relative_to(root).as_posix()
        dirnames[:] = sorted(name for name in dirnames if not skip_entry(rel_dir, name))
        for name in sorted(filenames):
            rel = name if rel_dir == "." else f"{rel_dir}/{name}"
            if file_kind(rel, file_ceiling, data_ceiling) is not None:
                out.append(rel)
    return out


def file_records(root, file_ceiling, data_ceiling):
    records = []
    for rel in file_targets(root, file_ceiling, data_ceiling):
        try:
            text = (root / rel).read_text(errors="strict")
        except (OSError, UnicodeDecodeError, ValueError) as error:
            die(f"{rel}: the file cannot be read ({error})")
        kind, ceiling = file_kind(rel, file_ceiling, data_ceiling)
        records.append({"path": rel, "kind": kind, "lines": len(text.splitlines()), "ceiling": ceiling, "recorded": None})
    return records


def check_total(path, data):
    total = data.get("total")
    if not isinstance(total, int) or isinstance(total, bool):
        die(f"{path}: the baseline's total must be an integer")
    return total


def baseline_entries(path, data):
    entries = {}
    for name, lines in data.items():
        if name == "total":
            continue
        if not isinstance(lines, int) or isinstance(lines, bool):
            die(f"{path}: the entry for {name} must be an integer line count")
        entries[name] = lines
    return entries


def load_baseline(path):
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as error:
        die(f"{path}: the baseline cannot be read ({error})")
    try:
        data = json.loads(raw)
    except ValueError as error:
        die(f"{path}: the baseline is unparsable ({error})")
    if not isinstance(data, dict):
        die(f"{path}: the baseline must be a JSON object holding {{path: lines}} plus an integer total")
    return {"total": check_total(path, data), "entries": baseline_entries(path, data)}


def file_line(record):
    if record["recorded"] is not None:
        return f"{record['path']} lines={record['lines']} recorded={record['recorded']}"
    return f"{record['path']} lines={record['lines']} ceiling={record['ceiling']}"


def file_violations(records):
    out = []
    for record in records:
        if record["recorded"] is not None:
            if record["lines"] > record["recorded"]:
                out.append(record)
        elif record["lines"] > record["ceiling"]:
            out.append(record)
    return out


def write_baseline(baseline_path, total, entries):
    payload = {"total": total}
    payload.update(entries)
    try:
        baseline_path.write_text(json.dumps(payload, indent=2) + "\n")
    except OSError as error:
        die(f"{baseline_path}: the baseline cannot be written ({error})")


def dropped_entries(previous, entries):
    old = previous["entries"] if previous else {}
    return [name for name in old if name not in entries]


def rebaseline_refusal(baseline_path, previous, total):
    if previous is None:
        return (
            f"--rebaseline refuses: {baseline_path} is missing, so there is no prior total to hold this scan against — writing {total} "
            "would establish the ratchet from nothing, and deleting the baseline is not a way to raise it (ADR-0059 decision 4). "
            'If the baseline is genuinely new, or was lost and is being re-established deliberately: --rebaseline --reset --grew-because "<why>"'
        )
    return (
        f"--rebaseline refuses: the total would rise from {previous['total']} to {total} — the ratchet is shrink-only, and a rebaseline can only lower it (ADR-0059 decision 4). "
        "A deliberate raise is explicit and explained: --rebaseline --reset "
        '--grew-because "<what grew and why>" — it prints the growth it accepts'
    )


def rebaseline_reset_note(previous, entries, total, reason):
    before = "(no baseline)" if previous is None else previous["total"]
    print(f"reset: the total rises from {before} to {total} — reason: {reason}")
    old = previous["entries"] if previous else {}
    grown = sorted(((entries[p] - old.get(p, 0), p) for p in entries if entries[p] > old.get(p, 0)), reverse=True)
    for delta, path in grown[:10]:
        print(f"  {path}: {old.get(path, 0)} → {entries[path]} (+{delta})")
    if len(grown) > 10:
        print(f"  (+{len(grown) - 10} more raised entries)")


def accept_raise(baseline_path, previous, entries, total, args):
    if not args.reset:
        die(rebaseline_refusal(baseline_path, previous, total))
    reason = (args.grew_because or "").strip()
    if not reason:
        die('--reset needs --grew-because "<what grew and why>" — an unexplained raise is the reset hole this pair closes (ADR-0059 decision 4)')
    rebaseline_reset_note(previous, entries, total, reason)


def file_rebaseline(baseline_path, records, args):
    previous = load_baseline(baseline_path)
    over = [record for record in records if record["lines"] > record["ceiling"]]
    total = sum(record["lines"] for record in over)
    entries = {record["path"]: record["lines"] for record in sorted(over, key=lambda record: record["path"])}
    if previous is None or total > previous["total"]:
        accept_raise(baseline_path, previous, entries, total, args)
    write_baseline(baseline_path, total, entries)
    dropped = dropped_entries(previous, entries)
    print(f"baseline written: {baseline_path} ({len(entries)} entries, total={total})")
    if dropped:
        print(f"dropped (at or under the ceiling now, or gone): {', '.join(dropped)}")
    print(f"files={len(records)} over={len(over)} baselined={len(entries)}")
    return 0


def file_ceilings(args):
    file_ceiling = FILE_LINES_CEILING if args.max_file_lines is None else args.max_file_lines
    data_ceiling = DATA_LINES_CEILING if args.max_data_lines is None else args.max_data_lines
    return file_ceiling, data_ceiling


def file_baseline(baseline_path, records):
    previous = load_baseline(baseline_path)
    if previous is None:
        die(f"{baseline_path}: the baseline is missing — the shrink-only ratchet has no state to judge against; --rebaseline writes it (ADR-0059 decision 4)")
    present = {record["path"] for record in records}
    stale = sorted(path for path in previous["entries"] if path not in present)
    if stale:
        die(f"{baseline_path}: a stale entry for {stale[0]} — the path is no longer in the judged set, and a stale entry is refused, never ignored (--rebaseline drops it)")
    for record in records:
        record["recorded"] = previous["entries"].get(record["path"])
    return previous


def file_report(records, over, violations, baselined, args):
    if args.json:
        print(
            json.dumps(
                {
                    "root": args.root,
                    "thresholds": {"file": args.max_file_lines or FILE_LINES_CEILING, "data": args.max_data_lines or DATA_LINES_CEILING},
                    "counts": {"files": len(records), "over": len(over), "baselined": baselined},
                    "files": records,
                },
                indent=2,
            )
        )
        return
    print(f"ccnscan — file length: code > {args.max_file_lines or FILE_LINES_CEILING}, data > {args.max_data_lines or DATA_LINES_CEILING}; {len(records)} files judged (--all prints every file)")
    flagged = {record["path"]: record for record in over}
    for record in violations:
        flagged.setdefault(record["path"], record)
    if args.all:
        shown = records
    else:
        shown = [flagged[path] for path in sorted(flagged, key=lambda path: (-flagged[path]["lines"], path))]
    for record in shown:
        print(file_line(record))
    if not shown:
        print("(nothing over the ceiling)")
    print(f"files={len(records)} over={len(over)} baselined={baselined}")


def file_pass(root, args):
    file_ceiling, data_ceiling = file_ceilings(args)
    baseline_path = Path(args.baseline) if args.baseline else root / BASELINE_NAME
    records = file_records(root, file_ceiling, data_ceiling)
    if args.rebaseline:
        return file_rebaseline(baseline_path, records, args)
    previous = file_baseline(baseline_path, records)
    over = [record for record in records if record["lines"] > record["ceiling"]]
    violations = file_violations(records)
    file_report(records, over, violations, len(previous["entries"]), args)
    if args.fail and violations:
        return 1
    return 0


def file_args_given(args):
    return args.baseline is not None or args.max_file_lines is not None or args.max_data_lines is not None

def function_baseline_path(args, root):
    return Path(args.function_baseline) if args.function_baseline else root / FUNCTION_BASELINE_NAME


def function_recorded(baseline_path):
    data = load_baseline(baseline_path)
    return None if data is None else data["total"]


def function_missing_refusal(baseline_path, over_total):
    die(
        f"{baseline_path}: the baseline is missing — {over_total} functions are over the ceiling and no recorded total holds them, "
        "so the shrink-only ratchet has nothing to judge against (ADR-0055's third amendment). "
        "Recording the debt takes --rebaseline-functions --reset --grew-because \"<why>\""
    )


def function_report(args, files, functions, totals, recorded):
    if args.json:
        print(
            json.dumps(
                {
                    "root": args.root,
                    "thresholds": {"ccn": args.ccn, "lines": args.lines},
                    "counts": {
                        "files": len(files),
                        "functions": len(functions),
                        "ccn_over": len(totals[2]),
                        "length_over": len(totals[1]),
                        "recorded": recorded,
                    },
                    "functions": functions,
                },
                indent=2,
            )
        )
        return
    print_table(functions, totals, files, args, recorded)


def function_totals(args, functions):
    length_over = [f for f in functions if f["lines"] > args.lines]
    ccn_over = [f for f in functions if f["ccn"] > args.ccn]
    over = [f for f in functions if f["lines"] > args.lines or f["ccn"] > args.ccn]
    return over, length_over, ccn_over


def function_verdict(args, baseline_path, length_over, ccn_over):
    recorded = function_recorded(baseline_path)
    if recorded is None and length_over and args.fail:
        function_missing_refusal(baseline_path, len(length_over))
    allowed = 0 if recorded is None else recorded
    if args.fail and (ccn_over or len(length_over) > allowed):
        return recorded, 1
    return recorded, 0


def function_pass(args, root):
    functions, files = census(root)
    totals = function_totals(args, functions)
    baseline_path = function_baseline_path(args, root)
    recorded, code = function_verdict(args, baseline_path, totals[1], totals[2])
    function_report(args, files, functions, totals, recorded)
    if code:
        sys.exit(code)


def function_rebaseline(baseline_path, args, root):
    functions, files = census(root)
    length_over = [f for f in functions if f["lines"] > args.lines]
    total = len(length_over)
    previous = load_baseline(baseline_path)
    if previous is None or total > previous["total"]:
        accept_raise(baseline_path, previous, {}, total, args)
    write_baseline(baseline_path, total, {})
    print(f"baseline written: {baseline_path} (total={total} functions over {args.lines} lines)")
    for entry in length_over[:10]:
        print(f"  {entry['path']}:{entry['line']} {entry['name']} lines={entry['lines']}")
    if len(length_over) > 10:
        print(f"  (+{len(length_over) - 10} more)")
    print(f"files={len(files)} functions={len(functions)} length-over={total} recorded={total}")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("root", nargs="?", default=".", help="repo root (default: the whole tree)")
    parser.add_argument("--json", action="store_true", help="machine-readable census")
    parser.add_argument("--ccn", type=int, default=CCN_CEILING, help=f"CCN ceiling (default {CCN_CEILING})")
    parser.add_argument("--lines", type=int, default=LINES_CEILING, help=f"length ceiling (default {LINES_CEILING})")
    parser.add_argument("--fail", action="store_true", help="exit 1 when a function is over the ceiling (#626)")
    parser.add_argument("--all", action="store_true", help="print every function, not just the over-ceiling ones")
    parser.add_argument("--files", action="store_true", help="judge file lengths instead of functions (#657, ADR-0059)")
    parser.add_argument("--max-file-lines", type=int, default=None, metavar="N", help=f"code file ceiling (default {FILE_LINES_CEILING})")
    parser.add_argument("--max-data-lines", type=int, default=None, metavar="N", help=f"JSON data ceiling (default {DATA_LINES_CEILING})")
    parser.add_argument("--baseline", metavar="PATH", default=None, help=f"the shrink-only ratchet baseline (default {BASELINE_NAME} at the root)")
    parser.add_argument("--function-baseline", metavar="PATH", default=None, help=f"the function over-count ratchet (default {FUNCTION_BASELINE_NAME} at the root)")
    parser.add_argument("--rebaseline-functions", action="store_true", help="rewrite the function ratchet from the current scan; refuses to raise the total")
    parser.add_argument("--rebaseline", action="store_true", help="rewrite the baseline from the current scan; refuses to raise the total")
    parser.add_argument("--reset", action="store_true", help="with --rebaseline: accept a raise, which requires --grew-because (ADR-0059 decision 4)")
    parser.add_argument("--grew-because", metavar="WHY", default=None, help="with --rebaseline --reset: the reason the total rises; printed with the accepted growth")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    if not root.is_dir():
        die(f"{root} is not a directory")

    if args.rebaseline and args.rebaseline_functions:
        die("--rebaseline writes the file baseline and --rebaseline-functions the function ratchet; pass one")
    if args.rebaseline_functions:
        sys.exit(function_rebaseline(function_baseline_path(args, root), args, root))
    if args.files or args.rebaseline:
        sys.exit(file_pass(root, args))
    if file_args_given(args):
        die("--baseline/--max-file-lines/--max-data-lines judge files; pass --files (or --rebaseline)")
    function_pass(args, root)


if __name__ == "__main__":
    main()
