"""The bash tokenizer's heredoc machinery: introductions, the pending queue
and the opaque body skip.

A heredoc body is data — the `if (x) { && ||` line inside one is not a
decision of the function around it, and a brace inside one cannot close a
body. The delimiter is read from the `<<` / `<<-` operator (tab-stripped or
not, quoted or not), queued until the newline that ends the introducer line,
and the body runs to the delimiter's own line.
"""

from ccnscanlib.bashscan import BashScan


class BashHeredocs(BashScan):
    def redirect(self):
        assert self.text[self.i] == "<", f"redirect was entered at {self.i} of {self.path} on {self.text[self.i]!r}, which step() sends here only for the character that opens a redirect"
        tokens = len(self.toks)
        if self.text.startswith("<<<", self.i):
            self.emit("punct", "<<<")
            self.i += 3
        elif self.text.startswith("<<", self.i):
            self.heredoc_intro()
        else:
            self.word_or_op()
        assert len(self.toks) > tokens, f"the redirect at {self.i} of {self.path} emitted nothing, so the lexer would read the same character as another redirect forever"

    def heredoc_intro(self):
        assert self.text.startswith("<<", self.i), f"heredoc_intro ran at {self.i} of {self.path} on {self.text[self.i:self.i + 2]!r}, which redirect() sends here only once the source has shown a here-document operator"
        start = self.i
        queued = len(self.heredocs)
        i, strip_tabs = self.heredoc_operator(start + 2)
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
        assert len(self.heredocs) == queued + 1, f"the here-document operator at {start} of {self.path} queued {len(self.heredocs) - queued} delimiters, so the body at line {self.line} would be tokenized as code"
        assert self.i > start, f"the here-document operator at {start} of {self.path} left the cursor at {self.i}, so the lexer would read the operator again as another one"

    def heredoc_operator(self, i):
        assert 0 <= i <= self.n, f"the here-document operator was read from index {i} of {self.path}, outside the source, and the tab-strip test would look for a dash past the end of the file"
        index, strip_tabs = (i + 1, True) if i < self.n and self.text[i] == "-" else (i, False)
        assert index in (i, i + 1), f"the here-document operator at {i} of {self.path} consumed to {index}, and a delimiter that starts neither at the operator nor one character later would swallow part of the operator itself"
        return (index, strip_tabs)

    def heredoc_quote(self, i):
        assert 0 <= i <= self.n, f"the delimiter quote was looked for at index {i} of {self.path}, outside the source, and the scan would read characters the here-document operator never emitted"
        while i < self.n and self.text[i] in " \t":
            i += 1
        quote = None
        if i < self.n and self.text[i] in "'\"":
            quote = self.text[i]
            i += 1
        assert quote in (None, "'", '"'), f"the delimiter of the here-document at {i} of {self.path} was read as the quote {quote!r}, which is neither a quote nor no quote, and heredoc_intro() would look for a closing character that was never opened"
        return (i, quote)

    def heredoc_delim_end(self, i):
        assert 0 <= i <= self.n, f"the delimiter was scanned from index {i} of {self.path}, outside the source, and the delimiter queued for the body would be cut from characters that are not there"
        j = i
        while j < self.n and self.text[j] not in " \t\r\n;|&<>()\"'":
            j += 1
        assert j <= self.n, f"the delimiter scan from {i} of {self.path} ran to {j}, past the {self.n}-character source, and the delimiter queued for the body would be cut past the end of the file"
        return j

    def drain_heredocs(self):
        assert self.i <= self.n, f"the queued here-documents were drained at cursor {self.i} of {self.path}, past the {self.n}-character source, and the first body would be read off the end"
        for delim, strip_tabs, start_line in list(self.heredocs):
            self.heredocs.remove((delim, strip_tabs, start_line))
            self.skip_heredoc_body(delim, strip_tabs, start_line)
        assert self.heredocs == [], f"draining the here-documents queued by line {self.line} of {self.path} left {self.heredocs!r} in the queue, so the next newline would treat an already-consumed body as code"

    def skip_heredoc_body(self, delim, strip_tabs, start_line):
        assert start_line >= 1, f"the here-document body queued at line {start_line} of {self.path} names a line before the first, so its refusal would point a reader at a line that does not exist"
        start = self.i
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
                assert self.i > start, f"the here-document body `{delim}` opened at line {start_line} of {self.path} left the cursor at {self.i}, where it started, so the delimiter line would be read again as code"
                return
        self.fail(f"heredoc `{delim}` opened at line {start_line} is never closed")