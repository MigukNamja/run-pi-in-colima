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
