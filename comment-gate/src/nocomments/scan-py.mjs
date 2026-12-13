/**
 * scan-py.mjs — Python detection via the real tokenizer: one `python3 -c`
 * probe run per call reports comment tokens (line, column); the shebang on
 * line 1 is re-classified here. The probe is the differential oracle for
 * every other language in comment-gate/test/nocomments.test.mjs. scanPyBatch
 * tokenizes any number of sources in one probe run (#489); scanPy is its
 * single-source form, so per-file scanning keeps its exact failure shape —
 * a tokenize failure surfaces as `python3 tokenize failed:` followed by the
 * message python3's own tokenizer reported for that source (#1849).
 */

import { spawnSync } from "node:child_process";

export const PY_SPAN_PROG = `
import tokenize, json, sys, io, base64
req = json.loads(sys.stdin.buffer.read().decode("utf-8"))
out = []
for data64 in req:
    data = base64.b64decode(data64)
    if not data.endswith(b"\\n"):
        data += b"\\n"
    spans = []
    try:
        for t in tokenize.tokenize(io.BytesIO(data).readline):
            if t.type == tokenize.COMMENT:
                spans.append([t.start[0], t.start[1], t.end[0], t.end[1]])
    except (tokenize.TokenError, IndentationError, SyntaxError) as exc:
        out.append({"error": str(exc)})
    else:
        out.append(spans)
print(json.dumps(out))
`;

export function scanPy(text) {
  const [result] = scanPyBatch([text]);
  if (result.error) throw new Error(result.error);
  return result.spans;
}

export function scanPyBatch(texts) {
  const r = spawnSync("python3", ["-c", PY_SPAN_PROG], {
    input: Buffer.from(JSON.stringify(texts.map((t) => Buffer.from(t, "utf8").toString("base64"))), "utf8"),
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.error) {
    if (r.error.code === "ENOBUFS" || !cleanAnswer(r)) throw probeFailure(r);
  } else if (r.status === null) throw new Error(`the python3 probe was killed by signal ${r.signal}, so no source was tokenized`);
  else if (r.status !== 0) throw new Error(`python3 tokenize failed: ${r.stderr?.toString().trim() || `python3 exited ${r.status} with nothing on stderr`}`);
  const parsed = JSON.parse(r.stdout.toString("utf8"));
  if (!Array.isArray(parsed) || parsed.length !== texts.length) {
    const answered = Array.isArray(parsed) ? parsed.length : typeof parsed;
    throw new Error(`the python3 probe answered ${answered} for the ${texts.length} sources asked for; the probe program and this caller have to agree on one answer per source`);
  }
  return texts.map((text, i) => pyBatchResult(text, parsed[i]));
}

function cleanAnswer(r) {
  if (r.status !== 0) return false;
  try {
    JSON.parse(r.stdout?.toString("utf8"));
    return true;
  } catch {
    return false;
  }
}

function probeFailure(r) {
  if (r.error.code === "ENOBUFS") return new Error("the python3 probe answered past the maxBuffer scanPyBatch reads, so its answers were dropped; raise maxBuffer to read more");
  const remedy = r.error.code === "ENOENT" ? "; install python3 and put it on PATH" : "";
  return new Error(`the python3 probe never answered, so no source was tokenized: ${r.error.message}${remedy}`);
}

function pyBatchResult(text, res) {
  if (res === null || typeof res !== "object" || Array.isArray(res) || typeof res.error !== "string") {
    return { spans: pyTokens(text, res) };
  }
  return { error: `python3 tokenize failed: ${res.error}` };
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
