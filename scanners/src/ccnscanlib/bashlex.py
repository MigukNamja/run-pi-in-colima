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
        assert self.i <= self.n, f"the lexer of {self.path} was opened at cursor {self.i} against {self.n} characters, and step() reads text[self.i] before the loop tests the bound"
        while self.i < self.n:
            self.step()
        assert all(len(token) == 3 for token in self.toks), f"the {len(self.toks)} tokens the lexer cut from {self.path} include {next((token for token in self.toks if len(token) != 3), None)!r}, which is not a (kind, text, line) triple the decision counter unpacks"
        return self.toks

    def step(self):
        assert self.i < self.n, f"the step was taken at cursor {self.i} of {self.path}, past the {self.n}-character source, and reading text[self.i] would raise instead of naming the character"
        before = self.i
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
        assert self.i > before, f"the step taken at {before} of {self.path} left the cursor at {self.i}, so the lexer would run forever on the character it just read"

    def escape(self):
        assert self.text[self.i] == "\\", f"escape was entered at {self.i} of {self.path} on {self.text[self.i]!r}, which step() sends here only for a backslash, and the word scan would treat the escape as ordinary text"
        before = self.i
        if self.text.startswith("\n", self.i + 1):
            self.line += 1
            self.i += 2
        else:
            self.word()
        assert self.i >= min(before + 2, self.n), f"the escape at {before} of {self.path} left the cursor at {self.i}, short of the {min(before + 2, self.n)} a backslash always reaches, so the character it escapes would be lexed as code instead of consumed with it"
        assert self.i > before, f"the backslash at {before} of {self.path} left the cursor at {self.i}, so the lexer would escape the same character forever"

    def comment(self):
        assert self.text[self.i] == "#", f"comment was entered at {self.i} of {self.path} on {self.text[self.i]!r}, which step() sends here only for the hash that starts a comment at a token boundary"
        before = self.i
        found = self.text.find("\n", self.i)
        self.i = self.n if found < 0 else found
        assert self.i > before, f"the comment at {before} of {self.path} moved the cursor to {self.i}, which is not past the hash, and the lexer would read the comment's text as code"

    def opaque_start(self):
        assert self.i < self.n, f"opaque_start was asked about cursor {self.i} of {self.path}, past the {self.n}-character source, and reading text[self.i] would raise instead of naming the opener"
        starts = (
            self.text[self.i] == "`"
            or self.text.startswith("$(", self.i)
            or self.text.startswith("${", self.i)
        )
        assert not starts or self.text[self.i] in ("`", "$"), f"opaque_start() reported {starts!r} at {self.i} of {self.path} for {self.text[self.i]!r}, and a construct the lexer skips whole always opens with a backtick or a dollar"
        return starts

    def word(self):
        assert self.i < self.n, f"the word scan was started at {self.i} of {self.path}, past the {self.n}-character source, and there is no character to scan"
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
        assert self.i > start, f"the word scan started at {start} of {self.path} ended at {self.i}, so the lexer would emit the same word again and never leave it"

    def word_or_op(self):
        assert self.i < self.n, f"word_or_op was entered at {self.i} of {self.path}, past the {self.n}-character source, and text[self.i] would raise instead of naming the token"
        before = self.i
        if self.text[self.i] not in BASH_WORD_DELIMS:
            self.word()
        else:
            for op in BASH_OPS:
                if self.text.startswith(op, self.i):
                    self.emit("punct", op)
                    self.i += len(op)
                    break
            else:
                self.emit("punct", self.text[self.i])
                self.i += 1
        assert self.i > before, f"the token at {before} of {self.path} left the cursor at {self.i}, so the lexer would emit the same token again forever"