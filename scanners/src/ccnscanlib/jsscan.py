"""The JS-family tokenizer's literal scanners: the base class under JsLexer.

LANGUAGES (JS clause). `.mjs .cjs .js .ts .mts` through one JS-family
tokenizer — strings, regex literals, template literals with their `${…}`
expressions, and comments are lexed, never pattern-matched.

OPAQUE BY CHOICE. A template's literal text is text, not statements: a brace
inside one cannot close a body. Both are corpus cases, because both are
exactly what a brace-counting probe gets wrong (and did: a three-line logging
function read CCN 66 in the throwaway probe #622 was filed from).
"""

from ccnscanlib.common import ScanCursor, die


class JsScan(ScanCursor):
    """The scanners that consume text without ever emitting a decision:
    (kind, text, line) with kind in word/op/punct/string/regex/template."""

    def __init__(self, path, text):
        super().__init__(path, text)
        self.prev = None
        assert self.text is text and self.n == len(text), f"the JS scan of {path} holds {self.n} characters where its caller handed {len(text)}, so the literal scanners below would read a source that is not this file's"
        assert (self.i, self.line, self.toks) == (0, 1, []), f"the fresh scanner for {path} opened at cursor {self.i} on line {self.line} with {len(self.toks)} tokens already read, so its first lexeme is recorded against the wrong line"
        assert (self.i, self.line, self.toks, self.prev) == (0, 1, [], None), f"the fresh scanner for {path} opens at cursor {self.i} line {self.line} with {len(self.toks)} tokens already read and a previous token {self.prev!r}; the first lexeme would be recorded against the wrong line or filed as a continuation"

    def fail(self, message):
        assert message, f"fail() refused to scan {self.path} at line {self.line} without saying why; a refusal with no reason cannot be told from a scanner bug"
        assert self.line >= 1, f"fail() blames {self.path}:{self.line}, a line the file does not have, so the refusal points away from the text that caused it"
        die(f"{self.path}:{self.line}: {message}")

    def emit(self, kind, text):
        assert kind in ("word", "op", "punct", "string", "regex", "template"), f"the scanner emitted a {kind!r} token at line {self.line} of {self.path}; the JS rules in jsfun and jslex branch on these six kinds, and a seventh would read as none of them"
        token = (kind, text, self.line)
        self.toks.append(token)
        self.prev = token
        assert self.toks[-1] is token and self.prev is token, f"the {kind} token {text!r} read at line {self.line} of {self.path} was appended and the scanner does not hold it; the regex rule reads self.prev, so a token that is not there makes the next literal read as a comment"

    def line_comment(self):
        assert self.text.startswith("//", self.i), f"line_comment read {self.text[self.i:self.i + 2]!r} at cursor {self.i} of {self.path} as a line comment; the dispatch only enters it on '//', so the cursor has moved under the caller"
        before = self.i
        end = self.text.find("\n", self.i)
        self.i = self.n if end < 0 else end
        assert self.i >= before + 2, f"the '//' at cursor {before} of {self.path} left the cursor at {self.i}; a comment that consumes less than its own two slashes reads the same text as a comment again"

    def block_comment(self):
        assert self.text.startswith("/*", self.i), f"block_comment read {self.text[self.i:self.i + 2]!r} at cursor {self.i} of {self.path} as a block comment; the dispatch only enters it on '/*'"
        before = self.i
        end = self.text.find("*/", self.i + 2)
        if end < 0:
            self.fail("unterminated block comment")
        self.line += self.text.count("\n", self.i, end)
        self.i = end + 2
        assert self.i > before, f"the '/*' at cursor {before} of {self.path} ended at cursor {self.i}; a comment that consumes no text leaves the scan loop reading its own opening again"

    def string(self, quote):
        assert quote in ("'", '"'), f"string() scanned {self.path} from cursor {self.i} for a literal delimited by {quote!r}; a JS-family string opens with a single or double quote"
        assert self.text[self.i] == quote, f"string() opened the literal at cursor {self.i} of {self.path}, which holds {self.text[self.i]!r} rather than the {quote} its caller matched — a scanner entered on the wrong cursor ends its literal at a quote that belongs to the code around it"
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
        assert self.text[self.i] == "`", f"template() read {self.text[self.i]!r} at cursor {self.i} of {self.path} as the start of a template literal; a backtick opens one and the scan loop matched it"
        start = self.i
        opened = self.template_resume(self.i + 1)
        assert self.i > start, f"the template literal at cursor {start} of {self.path} left the cursor at {self.i}, on its own backtick; the scan loop would read the same literal as a template again"
        return opened

    def template_resume(self, i):
        assert 0 < i <= self.n, f"template_resume resumed {self.path} at cursor {i}, outside the {self.n} characters of its text"
        handed_over = self.text[i - 1]
        assert handed_over in ("`", "{", "}"), f"template_resume resumed {self.path} at cursor {i}, which follows {handed_over!r} and not an opening backtick, the '{' that opens an expression or the '}' that closes it; the literal it scans is not the one its caller handed over"
        while i < self.n:
            ch = self.text[i]
            if ch == "\\":
                i += 2
                continue
            if ch == "`":
                self.i = i + 1
                self.emit("template", "`")
                return False
            if ch == "\n":
                self.line += 1
            if ch == "$" and self.text.startswith("{", i + 1):
                self.i = i + 2
                return True
            i += 1
        self.i = self.n
        self.fail("unterminated template literal")

    def regex(self):
        assert self.text[self.i] == "/", f"regex() scanned {self.path} from cursor {self.i}, which holds {self.text[self.i]!r} rather than the '/' of a regular expression"
        start = self.i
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
                assert self.i > start, f"the regular expression at cursor {start} of {self.path} left the cursor at {self.i}, on its own opening '/'; the scan loop would read the same literal as a comment again"
                return
            i += 1
        self.fail("unterminated regular-expression literal")

    def regex_flags(self, i):
        assert 0 <= i <= self.n, f"regex_flags read the flag run of {self.path} from cursor {i}, outside its {self.n} characters"
        while i < self.n and (self.text[i].isalnum() or self.text[i] in "_$"):
            i += 1
        assert i == self.n or not self.text[i].isalnum() and self.text[i] not in "_$", f"regex_flags stopped the flag run of {self.path} at cursor {i}, which is itself a flag character; the cursor would point at the next regular expression with its flags still unread"
        return i
