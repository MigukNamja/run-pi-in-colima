"""The bash tokenizer's token machine: BashLexer over the BashScan skippers
and the BashHeredocs queue.

Words, operators and punctuation are cut at the delimiter set; a line
continuation is whitespace that never emits; `<<<` is its own token and a `<<`
opens a heredoc. The lexer never guesses: an unterminated string, substitution
or heredoc body refuses with the path and line that opened it.
"""

from ccnscanlib.bashheredoc import BashHeredocs

BASH_WORD_DELIMS = frozenset(" \t\r\n|&;()<>{}[]'\"`\\")
BASH_OPS = (";;&", ";;", ";&", "&&", "||", ">>", "<<-", "<<", "|", "&", ";", "(", ")", "{", "}", "<", ">", "[", "]")


class BashLexer(BashHeredocs):
    """One bash tokenizer: (kind, text, line) with kind in
    word/op/punct/string/heredoc. A comment starts only at a token boundary
    (so `foo#bar` and a quoted `"#"` stay words), `$( … )`, `${ … }`,
    `$(( … ))` and backticks are skipped whole, and a heredoc body is one
    opaque token — the three constructs a naive brace counter mistakes for
    code."""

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
