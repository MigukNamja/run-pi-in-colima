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

import assert from "node:assert/strict";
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
  assert(typeof text === "string", `scanPy tokenized ${typeof text}, not the file text — the registry hands it the content it read off the entry`);
  const [result] = scanPyBatch([text]);
  if (result.error) throw new Error(result.error);
  assert(Array.isArray(result.spans), `the probe answered ${typeof result.spans}, not a list of spans — findings reads the tokenized source's comments back out of it`);
  return result.spans;
}

export function scanPyBatch(texts) {
  assert(Array.isArray(texts), `the batch was asked to tokenize ${typeof texts}, not a list — callers hand it the contents of the files the entry loop selected`);
  const r = spawnSync("python3", ["-c", PY_SPAN_PROG], {
    input: Buffer.from(JSON.stringify(texts.map((t) => Buffer.from(t, "utf8").toString("base64"))), "utf8"),
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.error) {
    if (r.error.code === "ENOBUFS" || !cleanAnswer(r)) throw probeFailure(r);
  }
  if (r.status === null) throw new Error(`the python3 probe was killed by signal ${r.signal}, so no source was tokenized`);
  if (r.status !== 0) throw new Error(`python3 tokenize failed: ${r.stderr?.toString().trim() || `python3 exited ${r.status} with nothing on stderr`}`);
  assert(Buffer.isBuffer(r.stdout), `the probe rode back ${typeof r.stdout}, not bytes — a spawn that exited 0 answers its JSON on stdout`);
  const parsed = JSON.parse(r.stdout.toString("utf8"));
  if (!Array.isArray(parsed) || parsed.length !== texts.length) {
    const answered = Array.isArray(parsed) ? parsed.length : typeof parsed;
    throw new Error(`the python3 probe answered ${answered} for the ${texts.length} sources asked for; the probe program and this caller have to agree on one answer per source`);
  }
  return texts.map((text, i) => pyBatchResult(text, parsed[i]));
}

function cleanAnswer(r) {
  assert(
    typeof r?.status === "number" || r?.status === null,
    `cleanAnswer was handed a spawn answer whose exit status is ${typeof r?.status}, neither a status nor "killed by signal"; the status is the first thing cleanAnswer reads, and an answer that carries no usable one would be judged clean and handed on`,
  );
  if (r.status !== 0) return false;
  let parsed;
  try {
    parsed = JSON.parse(r.stdout?.toString("utf8"));
  } catch {
    return false;
  }
  assert(
    Array.isArray(parsed),
    `the probe exited ${r.status} and rode back ${typeof parsed}, not the list of per-source answers scanPyBatch reads; a document that parses but is not that list would be reported as a clean answer and then indexed into`,
  );
  return true;
}

function probeFailure(r) {
  const error = r.error;
  assert(
    error instanceof Error,
    `probeFailure was handed ${typeof error} as the spawn error; it reads .code and .message off it, and anything else would build a failure that names neither`,
  );
  const message = error.message;
  assert(
    typeof message === "string" && message.trim() !== "",
    `the spawn error carries no message, and probeFailure interpolates it as the reason the probe never answered — an empty one hands the operator a failure that says nothing about what went wrong`,
  );
  const code = error.code;
  if (code === "ENOBUFS") return new Error("the python3 probe answered past the maxBuffer scanPyBatch reads, so its answers were dropped; raise maxBuffer to read more");
  const remedy = code === "ENOENT" ? "; install python3 and put it on PATH" : "";
  return new Error(`the python3 probe never answered, so no source was tokenized: ${message}${remedy}`);
}

function pyBatchResult(text, res) {
  assert(typeof text === "string", `the per-source result was built from ${typeof text} — scanPyBatch maps it over the sources it asked the probe to tokenize`);
  if (res === null || typeof res !== "object" || Array.isArray(res) || typeof res.error !== "string") {
    const spans = pyTokens(text, res);
    assert(spans.every((sp) => sp.kind === "comment" || sp.kind === "shebang"), `a tokenized span carries no kind, or one the gate does not know — pySpan classifies every comment, and a line-1 shebang, and nothing else`);
    return { spans };
  }
  return { error: `python3 tokenize failed: ${res.error}` };
}

function pyTokens(text, toks) {
  assert(typeof text === "string", `the comment spans were mapped over ${typeof text} — pyBatchResult hands it the source the probe tokenized`);
  assert(Array.isArray(toks), `the span tuples arrived as ${typeof toks}, not a list — the probe answers a list of span tuples per source`);
  const lines = text.split("\n");
  const starts = pyLineStarts(lines);
  return toks.map(([sl, sc]) => pySpan(lines, starts, sl, sc));
}

function pyLineStarts(lines) {
  assert(Array.isArray(lines), `the line offsets were numbered over ${typeof lines} — pyTokens hands it the source split into lines`);
  const starts = [];
  let off = 0;
  for (const l of lines) {
    starts.push(off);
    off += l.length + 1;
  }
  assert(starts.length === lines.length, `the offsets answered ${starts.length} starts for ${lines.length} line(s) — pySpan indexes them one per line`);
  return starts;
}

function pySpan(lines, starts, sl, sc) {
  assert(Number.isInteger(sl) && sl >= 1 && sl <= lines.length, `the comment was placed at line ${sl} — python3's tokenize numbers lines from 1, so line 0 or a line past the end indexes no line`);
  assert(Number.isInteger(sc) && sc >= 0, `the comment was placed at column ${sc} — tokenize counts columns from 0`);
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
