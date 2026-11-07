/**
 * scan-py.mjs — Python detection via the real tokenizer: `python3 -c` with a
 * tokenize-based probe program reports comment tokens (line, column); the
 * shebang on line 1 is re-classified here. The probe is the differential
 * oracle for every other language in comment-gate/test/nocomments.test.mjs.
 */

import { spawnSync } from "node:child_process";

export const PY_SPAN_PROG = `
import tokenize, json, sys, io
data = sys.stdin.buffer.read()
if not data.endswith(b"\\n"):
    data += b"\\n"
out = []
try:
    for t in tokenize.tokenize(io.BytesIO(data).readline):
        if t.type == tokenize.COMMENT:
            out.append([t.start[0], t.start[1], t.end[0], t.end[1]])
except (tokenize.TokenError, IndentationError, SyntaxError) as exc:
    print(json.dumps({"error": str(exc)}))
    sys.exit(1)
print(json.dumps(out))
`;

export function scanPy(text) {
  const r = spawnSync("python3", ["-c", PY_SPAN_PROG], {
    input: Buffer.from(text, "utf8"),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) {
    const detail = (r.stderr || r.error?.message || "unknown tokenize failure").toString().trim();
    throw new Error(`python3 tokenize failed: ${detail}`);
  }
  return pyTokens(text, JSON.parse(r.stdout.toString("utf8")));
}

function pyTokens(text, toks) {
  const lines = text.split("\n");
  const starts = pyLineStarts(lines);
  return toks.map(([sl, sc]) => pySpan(lines, starts, sl, sc));
}

function pyLineStarts(lines) {
  const starts = [];
  let off = 0;
  for (const l of lines) {
    starts.push(off);
    off += l.length + 1;
  }
  return starts;
}

function pySpan(lines, starts, sl, sc) {
  const lineText = lines[sl - 1] ?? "";
  const isFullLine = lineText.slice(0, sc).trim() === "";
  const isShebang = sl === 1 && lineText.startsWith("#!");
  return {
    start: starts[sl - 1] + sc,
    end: starts[sl - 1] + lineText.length,
    line: sl,
    kind: isShebang ? "shebang" : "comment",
    fullLine: isFullLine,
    col: sc,
  };
}
