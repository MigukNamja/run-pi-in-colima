"""The JS-family tokenizer's literal scanners: the base class under JsLexer.

LANGUAGES (JS clause). `.mjs .cjs .js .ts .mts` through one JS-family
tokenizer — strings, regex literals, template literals with their `${…}`
expressions, and comments are lexed, never pattern-matched.

OPAQUE BY CHOICE. A template's literal text is text, not statements: a brace
inside one cannot close a body. Both are corpus cases, because both are
exactly what a brace-counting probe gets wrong (and did: a three-line logging
function read CCN 66 in the throwaway probe #622 was filed from).
"""

from ccnscanlib.common import die


class JsScan:
    """Cursor state and the scanners that consume text without ever emitting a
    decision: (kind, text, line) with kind in word/op/punct/string/regex/
    template."""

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
