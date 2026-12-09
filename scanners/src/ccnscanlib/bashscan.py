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
            return self.skip_single(start)
        return self.skip_span(start, ['"', None])

    def skip_single(self, start):
        end = self.text.find("'", start + 1)
        if end < 0:
            self.fail("unterminated single-quoted string")
        return end + 1

    def skip_backticks(self, start):
        return self.skip_span(start, ["`", None])

    def skip_dollar(self, start):
        return self.skip_span(start, ["$", self.text[start + 1], 1])

    def skip_span(self, start, frame):
        stack = [frame]
        i = start + 2 if frame[0] == "$" else start + 1
        for _ in range(self.n + 2):
            if i >= self.n:
                break
            i = self.STEPS[stack[-1][0]](self, i, stack)
            if not stack:
                return i
        self.fail(self.unterminated(stack[-1]))

    def unterminated(self, frame):
        if frame[0] == '"':
            return "unterminated double-quoted string"
        if frame[0] == "`":
            return "unterminated backtick substitution"
        closer = "}" if frame[1] == "{" else ")"
        return f"unterminated `${{` or `$(` — no closing `{closer}`"

    def step_double(self, i, stack):
        ch = self.text[i]
        if ch == "\\":
            return i + 2
        if ch == '"':
            stack.pop()
        elif ch == "`":
            stack.append(["`", None])
        elif self.text.startswith("$(", i) or self.text.startswith("${", i):
            stack.append(["$", self.text[i + 1], 1])
            return i + 2
        return i + 1

    def step_backtick(self, i, stack):
        ch = self.text[i]
        if ch == "\\":
            return i + 2
        if ch == "`":
            stack.pop()
        return i + 1

    def step_dollar(self, i, stack):
        ch = self.text[i]
        frame = stack[-1]
        if ch == "\\":
            return i + 2
        if ch == "'":
            return self.skip_single(i)
        if ch == '"':
            stack.append(['"', None])
        elif ch == frame[1]:
            frame[2] += 1
        elif ch == (")" if frame[1] == "(" else "}"):
            frame[2] -= 1
            if frame[2] == 0:
                stack.pop()
        return i + 1

    STEPS = {'"': step_double, "`": step_backtick, "$": step_dollar}