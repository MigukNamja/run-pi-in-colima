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
        if self.text.startswith("<<<", self.i):
            self.emit("punct", "<<<")
            self.i += 3
            return
        if self.text.startswith("<<", self.i):
            self.heredoc_intro()
            return
        self.word_or_op()

    def heredoc_intro(self):
        start = self.i
        i, strip_tabs = self.heredoc_operator(self.i + 2)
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

    def heredoc_operator(self, i):
        if i < self.n and self.text[i] == "-":
            return (i + 1, True)
        return (i, False)

    def heredoc_quote(self, i):
        while i < self.n and self.text[i] in " \t":
            i += 1
        if i >= self.n or self.text[i] not in "'\"":
            return (i, None)
        return (i + 1, self.text[i])

    def heredoc_delim_end(self, i):
        j = i
        while j < self.n and self.text[j] not in " \t\r\n;|&<>()\"'":
            j += 1
        return j

    def drain_heredocs(self):
        for delim, strip_tabs, start_line in list(self.heredocs):
            self.heredocs.remove((delim, strip_tabs, start_line))
            self.skip_heredoc_body(delim, strip_tabs, start_line)

    def skip_heredoc_body(self, delim, strip_tabs, start_line):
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
                return
        self.fail(f"heredoc `{delim}` opened at line {start_line} is never closed")
