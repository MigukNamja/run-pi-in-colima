"""The JS-family tokenizer: JsLexer over JsScan's literal scanners, plus the
lexical sets the recognizers share.

A comment starts only where the scanner says so, a `?` inside a string or
regex is text, and a `${ … }` expression is lexed as code again — so a brace
inside a template cannot close a body and a decision inside a literal cannot
count. The lexer never guesses: an unterminated literal refuses with the path
and line that opened it.
"""

from ccnscanlib.jsscan import JsScan

JS_OPS = sorted(
    {
        "...", "===", "!==", "**=", "&&=", "||=", "??=", "=>", "==", "!=",
        "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=",
        "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**", "?", ":", "=", "+",
        "-", "*", "/", "%", "<", ">", "!", "~", "^", "&", "|", ".",
    },
    key=len,
    reverse=True,
)
JS_REGEX_AFTER_WORDS = frozenset(
    {"return", "typeof", "case", "in", "of", "new", "delete", "void", "instanceof", "yield", "await", "else", "do", "throw"}
)
JS_REGEX_AFTER_PUNCT = frozenset("([{,}")
JS_RESERVED = frozenset(
    """if else for while do switch case default break continue return throw try catch finally new
    delete typeof instanceof in of void yield await class extends super this import export from as
    function var let const static debugger with""".split()
)


class JsLexer(JsScan):
    """One JS-family tokenizer: (kind, text, line) with kind in
    word/op/punct/string/regex/template. Strings, regex literals and template
    text never reach the counting pass, so a brace inside one cannot close a
    body and a `?` inside one cannot count as a decision."""

    def run(self):
        assert self.i == 0, f"run() scanned {self.path} from cursor {self.i}, so the first {self.i} characters produced no token and the census would miss the head of the file"
        self.code()
        assert self.i == self.n, f"the scan of {self.path} stopped at cursor {self.i} of its {self.n} characters, leaving the tail untokenized and its braces and literals out of the census"
        return self.toks

    def code(self):
        assert self.i <= self.n, f"code() resumed {self.path} at cursor {self.i}, past its last character at {self.n - 1}"
        braces = []
        while self.i < self.n:
            before = self.i
            ch = self.text[self.i]
            if braces and ch in "{}":
                self.nested_brace(ch, braces)
            elif self.lexeme(ch):
                braces.append(0)
            assert self.i > before, f"code() read {ch!r} at cursor {before} of {self.path} and the cursor did not move, so the scan would read the same character forever"
        if braces:
            self.fail("unterminated `${` expression inside a template literal")

    def nested_brace(self, ch, braces):
        assert braces, f"nested_brace read the {len(braces)}-deep brace stack of {self.path} while deciding what {ch!r} does to a body"
        assert braces[-1] >= 0, f"the innermost brace of {self.path} has opened {braces[-1]} times, and a negative depth would close a body that never opened"
        self.i += 1
        if ch == "{":
            self.emit("punct", "{")
            braces[-1] += 1
        elif braces[-1] == 0:
            braces.pop()
            if self.template_resume(self.i):
                braces.append(0)
        else:
            self.emit("punct", "}")
            braces[-1] -= 1

    def lexeme(self, ch):
        assert self.i < self.n, f"lexeme() took {ch!r} as the character at cursor {self.i}, but {self.path} holds {self.n} characters and the cursor is past its end"
        before = self.i
        flag = False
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
            flag = self.template()
        elif ch == "/" and self.regex_allowed():
            self.regex()
        else:
            self.word_or_op()
        assert self.i > before, f"the lexeme {ch!r} at cursor {before} of {self.path} consumed no text, so the scan loop would read the same character forever"
        return flag

    def regex_allowed(self):
        assert self.prev is None or len(self.prev) == 3, f"regex_allowed unpacked {self.prev!r} as the token before the '/' at cursor {self.i} of {self.path}; a token is (kind, text, line)"
        if self.prev is None:
            return True
        kind, text, _line = self.prev
        allowed = False
        if kind == "word":
            allowed = text in JS_REGEX_AFTER_WORDS
        elif kind == "op":
            allowed = text not in ("++", "--")
        elif kind == "punct":
            allowed = text in JS_REGEX_AFTER_PUNCT
        assert kind in ("word", "op", "punct", "string", "regex", "template"), f"the '/' at cursor {self.i} of {self.path} follows a {kind!r} token, and the regex rule has no case for it — an unrecognised kind must not read as a regex"
        return allowed

    def word_or_op(self):
        assert self.i < self.n, f"word_or_op read {self.text[self.i]!r} at cursor {self.i} of {self.path}, which holds {self.n} characters"
        ch = self.text[self.i]
        before = self.i
        found = False
        if ch.isalnum() or ch in "_$":
            j = self.i
            while j < self.n and (self.text[j].isalnum() or self.text[j] in "_$"):
                j += 1
            self.emit("word", self.text[self.i : j])
            self.i = j
            found = True
        else:
            for op in JS_OPS:
                if self.text.startswith(op, self.i):
                    self.emit("op", op)
                    self.i += len(op)
                    found = True
                    break
        if not found:
            self.emit("punct", ch)
            self.i += 1
        assert self.i > before, f"the word or operator at cursor {before} of {self.path} consumed no text, so the scan loop would emit the same token forever"
