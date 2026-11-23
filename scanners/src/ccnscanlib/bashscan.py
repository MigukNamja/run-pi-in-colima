"""The bash tokenizer's quoting and substitution skippers: the base class
under BashLexer.

A comment starts only at a token boundary (so `foo#bar` and a quoted `"#"`,
stay words), and a quoted string, backtick substitution, `$( … )` or `${ … }`
is consumed whole — the three constructs a naive brace counter mistakes for
code. A substitution inside a double-quoted string is skipped with it, and a
quote inside a substitution is skipped with that.
"""

from ccnscanlib.common import die


class BashScan:
    """Cursor state and the opaque-span skippers: everything here consumes
    text and moves the cursor; none of it emits a decision."""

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
