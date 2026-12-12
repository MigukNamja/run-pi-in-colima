/**
 * scan-dockerfile.mjs — the Dockerfile line scanner: `#` comments, the kept
 * `# syntax=` / `# escape=` parser directives (only in the leading directive
 * region), and heredoc body suppression (`<<EOF` until the terminator line).
 * Pinned differentially against real docker builds in
 * comment-gate/test/nocomments.test.mjs.
 */

import assert from "node:assert/strict";
import { pushRestOfLine, walkLines } from "./spans.mjs";

export function scanDockerfile(text) {
  assert(typeof text === "string", `scanDockerfile reads ${typeof text}, not the file text — the registry hands it the content it read off the entry`);
  const st = { spans: [], directiveRegion: true, heredocDelim: null };
  walkLines(text, (raw, at, lineNo) => dockerLine(st, raw, at, lineNo));
  assert(st.spans.every((sp) => sp.start >= 0 && sp.end >= sp.start), `a Dockerfile span runs backwards — pushRestOfLine built it from an offset the line walk did not open at`);
  return st.spans;
}

function dockerLine(st, raw, at, lineNo) {
  assert(typeof raw === "string", `the Dockerfile line scanner read ${typeof raw}, not a line of text — walkLines hands it each line's text`);
  assert(Number.isInteger(lineNo) && lineNo >= 1, `the Dockerfile line was classified as line ${lineNo} — walkLines numbers the lines it walks from 1`);
  if (st.heredocDelim) {
    st.heredocDelim = dockerHeredocStep(st.heredocDelim, raw);
    return;
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith("#")) {
    const i = raw.indexOf("#");
    const kind = dockerKind(trimmed, st.directiveRegion);
    pushRestOfLine(st.spans, raw.slice(i), at + i, { line: lineNo, kind });
    return;
  }
  if (trimmed !== "") st.directiveRegion = false;
  st.heredocDelim = dockerHeredocOpen(raw);
}

function dockerKind(trimmed, directiveRegion) {
  assert(typeof trimmed === "string", `the directive decision read ${typeof trimmed}, not the line's text — dockerLine hands it the line's trimmed text`);
  assert(typeof directiveRegion === "boolean", `the directive decision saw a region flag of ${typeof directiveRegion} — the scanner carries it as a boolean`);
  if (!/^#\s*(syntax|escape)\s*=/i.test(trimmed)) return "comment";
  return directiveRegion ? "directive" : "comment";
}

function dockerHeredocStep(delim, raw) {
  assert(typeof delim === "string" && delim !== "", `the heredoc body was matched against ${JSON.stringify(delim)} — dockerHeredocOpen arms a delimiter only from a matched <<word`);
  assert(typeof raw === "string", `the heredoc terminator test read ${typeof raw}, not a line of text — walkLines hands it each line's text`);
  return raw.trim() === delim ? null : delim;
}

function dockerHeredocOpen(raw) {
  assert(typeof raw === "string", `the heredoc open was matched against ${typeof raw}, not a line of text — dockerLine hands it the line's text`);
  const m = raw.match(/<<-?\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/);
  assert(m === null || m[1].length > 0, `the << match answered a capture with no word — an empty delimiter would arm a heredoc that every blank line ends`);
  return m ? m[1] : null;
}
