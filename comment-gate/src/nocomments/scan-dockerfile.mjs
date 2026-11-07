/**
 * scan-dockerfile.mjs — the Dockerfile line scanner: `#` comments, the kept
 * `# syntax=` / `# escape=` parser directives (only in the leading directive
 * region), and heredoc body suppression (`<<EOF` until the terminator line).
 * Pinned differentially against real docker builds in
 * comment-gate/test/nocomments.test.mjs.
 */

import { pushRestOfLine, walkLines } from "./spans.mjs";

export function scanDockerfile(text) {
  const st = { spans: [], directiveRegion: true, heredocDelim: null };
  walkLines(text, (raw, at, lineNo) => dockerLine(st, raw, at, lineNo));
  return st.spans;
}

function dockerLine(st, raw, at, lineNo) {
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
  if (!/^#\s*(syntax|escape)\s*=/i.test(trimmed)) return "comment";
  return directiveRegion ? "directive" : "comment";
}

function dockerHeredocStep(delim, raw) {
  return raw.trim() === delim ? null : delim;
}

function dockerHeredocOpen(raw) {
  const m = raw.match(/<<-?\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/);
  return m ? m[1] : null;
}
