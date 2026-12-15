"""The bash tokenizer's quoting and substitution skippers: the base class
under BashLexer.

A comment starts only at a token boundary (so `foo#bar` and a quoted `"#"`,
stay words), and a quoted string, backtick substitution, `$( … )` or `${ … }`
is consumed whole — the three constructs a naive brace counter mistakes for
code. A substitution inside a double-quoted string is skipped with it, and a
quote inside a substitution is skipped with that.
"""

from ccnscanlib.common import raise_fault

BASH_TOKEN_KINDS = ("word", "punct", "string", "heredoc")


class BashScan:
    """Cursor state and the opaque-span skippers: everything here consumes
    text and moves the cursor; none of it emits a decision."""

    def __init__(self, path, text):
        assert isinstance(path, str), f"a scan was opened on {path!r}, which is not the path of a file, and every refusal the lexer raises names this value as the file it failed on"
        assert isinstance(text, str), f"the scan of {path} was handed {type(text).__name__} as its source, and a lexer that indexes text by character would read the wrong characters out of it"
        self.path = path
        self.text = text
        self.n = len(text)
        self.i = 0
        self.line = 1
        self.toks = []
        self.heredocs = []

    def fail(self, message):
        assert isinstance(message, str), f"the refusal for {self.path} carries the reason {message!r}, which is not text for a reader to read in the scanner's exit"
        assert self.line >= 1, f"the cursor refused {self.path} at line {self.line}, before the first line, and the refusal would name a line no reader can open"
        raise_fault(f"{self.path}:{self.line}: {message}")

    def emit(self, kind, text):
        assert kind in BASH_TOKEN_KINDS, f"the scanner emitted {text!r} as the kind {kind!r}, which no branch of the decision counter reads, so a decision inside it would go uncounted"
        assert text != "", f"the scanner emitted an empty {kind} token at line {self.line} of {self.path}, and the decision counter would score a token with no text in it"
        self.toks.append((kind, text, self.line))

    def string_token(self):
        start = self.i
        assert self.text[start] in ("'", '"'), f"the lexer entered string_token at {start} of {self.path} on {self.text[start]!r}, which step() sends here only for a character that opens a quoted string"
        end = self.skip_quotes(start)
        self.line += self.text.count("\n", start, end)
        self.i = end
        assert self.i > start, f"the string opened at {start} of {self.path} left the cursor at {self.i}, so the lexer would read the same quote again and never leave the string"
        self.emit("string", self.text[start])

    def opaque_token(self):
        start = self.i
        assert self.text[start] in ("`", "$"), f"the lexer entered opaque_token at {start} of {self.path} on {self.text[start]!r}, which opaque_start() reports only for a backtick or a dollar substitution"
        end = self.skip_backticks(start) if self.text[start] == "`" else self.skip_dollar(start)
        self.line += self.text.count("\n", start, end)
        self.i = end
        assert self.i > start, f"the substitution opened at {start} of {self.path} left the cursor at {self.i}, so its body would be tokenized as code instead of skipped whole"
        self.emit("string", self.text[start])

    def skip_quotes(self, start):
        assert self.text[start] in ("'", '"'), f"skip_quotes was asked to close the string opened at {start} of {self.path} with {self.text[start]!r}, which is not a quote, and it would scan to the next double quote and swallow code with it"
        end = self.skip_single(start) if self.text[start] == "'" else self.skip_span(start, ['"', None])
        assert end >= start + 2, f"the string opened at {start} of {self.path} closed at {end}, which does not reach past the opening and closing quote, so the cursor would land inside the string it just closed"
        return end

    def skip_single(self, start):
        assert self.text[start] == "'", f"skip_single was given index {start} of {self.path}, whose character is {self.text[start]!r} and not the single quote it scans past"
        end = self.text.find("'", start + 1)
        if end < 0:
            self.fail("unterminated single-quoted string")
        assert self.text[end] == "'", f"the single-quoted string at {start} of {self.path} ended at {end}, which is not the closing quote, so the cursor would resume inside the string"
        return end + 1

    def skip_backticks(self, start):
        assert self.text[start] == "`", f"skip_backticks was given index {start} of {self.path}, whose character is {self.text[start]!r} and not the backtick that opens the substitution"
        end = self.skip_span(start, ["`", None])
        assert end >= start + 2, f"the backtick span at {start} of {self.path} closed at {end}, which does not reach past the opening and closing backtick, so the cursor would resume inside the substitution"
        return end

    def skip_dollar(self, start):
        assert self.text[start] == "$", f"skip_dollar was given index {start} of {self.path}, whose character is {self.text[start]!r} and not the dollar that opens the substitution"
        end = self.skip_span(start, ["$", self.text[start + 1], 1])
        assert end >= start + 2, f"the dollar span at {start} of {self.path} closed at {end}, which does not reach past the two characters that open it, so the cursor would resume inside the substitution"
        return end

    def skip_span(self, start, frame):
        assert frame[0] in self.STEPS, f"skip_span was handed the frame {frame!r}, whose opener has no step in the skipper table, so the span would run to the end of {self.path} without ever closing"
        stack = [frame]
        i = start + 2 if frame[0] == "$" else start + 1
        for _ in range(self.n + 2):
            if i >= self.n:
                break
            i = self.STEPS[stack[-1][0]](self, i, stack)
            if not stack:
                assert i <= self.n, f"the span opened at {start} of {self.path} closed at {i}, past the {self.n}-character source, and the cursor would be left reading past the end"
                return i
        self.fail(self.unterminated(stack[-1]))

    def unterminated(self, frame):
        assert frame[0] in self.STEPS, f"unterminated was asked to explain the frame {frame!r}, whose opener no skipper pushes, so the refusal would name a construct the lexer never opened"
        if frame[0] == '"':
            return "unterminated double-quoted string"
        if frame[0] == "`":
            return "unterminated backtick substitution"
        assert frame[1] in ("(", "{"), f"the dollar frame {frame!r} names no `$(` or `${{` opener, so the refusal would tell the reader to look for a closing brace or paren that was never opened"
        closer = "}" if frame[1] == "{" else ")"
        return f"unterminated `${{` or `$(` — no closing `{closer}`"

    def step_double(self, i, stack):
        assert i < self.n, f"step_double was asked to step at {i} of {self.path}, past the {self.n}-character source, and the skip_span loop breaks on i >= {self.n} instead"
        assert stack[-1][0] == '"', f"step_double ran on the frame {stack[-1]!r} at {i} of {self.path}, which is not a double quote, so a nested backtick or substitution would be read as the closing quote"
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
        assert i < self.n, f"step_backtick was asked to step at {i} of {self.path}, past the {self.n}-character source, and the skip_span loop breaks on i >= {self.n} instead"
        assert stack[-1][0] == "`", f"step_backtick ran on the frame {stack[-1]!r} at {i} of {self.path}, which is not a backtick, so a quote inside the substitution would be read as its close"
        ch = self.text[i]
        if ch == "\\":
            return i + 2
        if ch == "`":
            stack.pop()
        return i + 1

    def step_dollar(self, i, stack):
        assert i < self.n, f"step_dollar was asked to step at {i} of {self.path}, past the {self.n}-character source, and the skip_span loop breaks on i >= {self.n} instead"
        frame = stack[-1]
        assert frame[0] == "$", f"step_dollar ran on the frame {frame!r} at {i} of {self.path}, which is not a dollar substitution, so a closing paren would be read as text"
        assert frame[2] >= 1, f"the dollar frame {frame!r} at {i} of {self.path} is already closed, so skip_span would have returned before stepping it again"
        ch = self.text[i]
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