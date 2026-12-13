/**
 * scan-sh-heredoc.mjs — the shell lexer's heredoc queue: `<<` arms a
 * delimiter token (quoted or bare, tab-stripped for `<<-`), body lines are
 * consumed verbatim until the delimiter matches, and the queue advances so
 * chained heredocs each get their body.
 */

import assert from "node:assert/strict";
import { isShSpace } from "./scan-sh-chars.mjs";

export function armShHeredoc(s) {
  assert(Array.isArray(s.heredocQueue), `the heredoc arming read the queue as ${typeof s.heredocQueue}, not a list — scan-sh.mjs builds the queue when a line arms heredocs`);
  assert(s.heredocActive === null || typeof s.heredocActive === "object", `the arming found an active heredoc of ${typeof s.heredocActive}, not a queued heredoc or none — shHeredocAdvance clears the active slot when the queue drains`);
  if (s.heredocQueue.length > 0 && !s.heredocActive) s.heredocActive = s.heredocQueue[0];
}

export function isShHeredocStart(s, fr, i) {
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the heredoc test read the "<" at offset ${i} of the ${s.n}-unit text — shLessThan routes a redirect here only inside the text`);
  assert(typeof fr.paren === "number", `the heredoc test consulted a paren depth of ${JSON.stringify(fr.paren)}, not a number — the code frame counts the parens a "<<" inside a group does not open`);
  if (s.text[i + 1] !== "<") return false;
  if (s.text[i + 2] === "<") return false;
  if (s.text[i - 1] === "<") return false;
  return fr.paren === 0 || fr.fromDollar;
}

export function armShHeredocToken(s, fr, i) {
  assert(s.text[i] === "<", `the heredoc token was armed at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the "<" that opens the redirect — shLessThan routes a heredoc start here only at it`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the token was armed at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  const h = readShHeredocDelim(s, i);
  if (h.delim) s.heredocQueue.push(h);
  fr.atWordStart = false;
  return Math.max(h.end, i + 2);
}

function readShHeredocDelim(s, i) {
  assert(s.text[i] === "<" && s.text[i + 1] === "<", `the delimiter was read at offset ${i}, which reads ${JSON.stringify(s.text[i] + s.text[i + 1])}, not the "<<" that arms a heredoc — armShHeredocToken routes the redirect here only at it`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the delimiter was read at offset ${i} of the ${s.n}-unit text — the token walk steps it inside the text`);
  let j = i + 2;
  let tabbed = false;
  if (s.text[j] === "-") {
    tabbed = true;
    j++;
  }
  while (j < s.n && isShSpace(s.text[j])) j++;
  if (s.text[j] === "'" || s.text[j] === '"') return shQuotedDelim(s, j, tabbed);
  return shBareDelim(s, j, tabbed);
}

function shQuotedDelim(s, j, tabbed) {
  assert(s.text[j] === "'" || s.text[j] === '"', `the quoted delimiter was read at offset ${j}, which reads ${JSON.stringify(s.text[j])}, not a quote — readShHeredocDelim routes a quoted delimiter here only at the quote it found`);
  assert(typeof tabbed === "boolean", `the delimiter carries a tab-strip flag of ${JSON.stringify(tabbed)}, not a boolean — readShHeredocDelim sets it from the "-" of "<<-"`);
  const q = s.text[j];
  j++;
  let delim = "";
  while (j < s.n && s.text[j] !== q) {
    delim += s.text[j];
    j++;
  }
  return { delim, tabbed, end: j + 1 };
}

function shBareDelim(s, j, tabbed) {
  assert(Number.isInteger(j) && j >= 0 && j <= s.n, `the bare delimiter was read at offset ${j} — the delimiter walk steps it to the end of the text at the latest`);
  assert(typeof tabbed === "boolean", `the delimiter carries a tab-strip flag of ${JSON.stringify(tabbed)}, not a boolean — readShHeredocDelim sets it from the "-" of "<<-"`);
  let delim = "";
  while (j < s.n && !/[\s|&;()<>\n]/.test(s.text[j])) {
    delim += s.text[j];
    j++;
  }
  return { delim, tabbed, end: j };
}

export function shHeredocLine(s, i) {
  assert(Number.isInteger(i) && i >= 0 && i <= s.n, `the heredoc line was consumed at offset ${i} — shHeredocLine steps it to the newline or the end of the text`);
  assert(s.heredocActive !== null && typeof s.heredocActive === "object", `the heredoc line ran with no active heredoc (${JSON.stringify(s.heredocActive)}) — scanSh routes a line here only while the queue holds one`);
  let j = s.text.indexOf("\n", i);
  const last = j < 0;
  if (last) j = s.n;
  const wasDelim = shHeredocIsDelim(s, s.text.slice(i, j));
  const next = last ? s.n : j + 1;
  if (!last) s.line++;
  if (wasDelim) shHeredocAdvance(s);
  return next;
}

function shHeredocIsDelim(s, content) {
  assert(s.heredocActive !== null && typeof s.heredocActive === "object", `the delimiter test ran with no active heredoc (${JSON.stringify(s.heredocActive)}) — shHeredocLine compares the line only while a heredoc is active`);
  assert(typeof content === "string", `the line was tested as ${typeof content}, not text — shHeredocLine slices the heredoc line out of the source`);
  const stripped = s.heredocActive.tabbed ? content.replace(/^\t+/, "") : content;
  return stripped === s.heredocActive.delim;
}

function shHeredocAdvance(s) {
  assert(Array.isArray(s.heredocQueue), `the queue was advanced as ${typeof s.heredocQueue}, not a list — the heredoc queue holds one entry per armed heredoc`);
  assert(s.heredocQueue.length > 0, `the queue advanced while empty — shHeredocLine shifts the active heredoc only while the queue still holds it (${s.heredocQueue.length} entries)`);
  s.heredocQueue.shift();
  s.heredocActive = s.heredocQueue[0] || null;
}
