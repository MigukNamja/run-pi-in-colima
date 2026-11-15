/**
 * scan-sh-heredoc.mjs — the shell lexer's heredoc queue: `<<` arms a
 * delimiter token (quoted or bare, tab-stripped for `<<-`), body lines are
 * consumed verbatim until the delimiter matches, and the queue advances so
 * chained heredocs each get their body.
 */

import { isShSpace } from "./scan-sh-chars.mjs";

export function armShHeredoc(s) {
  if (s.heredocQueue.length > 0 && !s.heredocActive) s.heredocActive = s.heredocQueue[0];
}

export function isShHeredocStart(s, fr, i) {
  if (s.text[i + 1] !== "<") return false;
  if (s.text[i + 2] === "<") return false;
  if (s.text[i - 1] === "<") return false;
  return fr.paren === 0 || fr.fromDollar;
}

export function armShHeredocToken(s, fr, i) {
  const h = readShHeredocDelim(s, i);
  if (h.delim) s.heredocQueue.push(h);
  fr.atWordStart = false;
  return Math.max(h.end, i + 2);
}

function readShHeredocDelim(s, i) {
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
  let delim = "";
  while (j < s.n && !/[\s|&;()<>\n]/.test(s.text[j])) {
    delim += s.text[j];
    j++;
  }
  return { delim, tabbed, end: j };
}

export function shHeredocLine(s, i) {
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
  const stripped = s.heredocActive.tabbed ? content.replace(/^\t+/, "") : content;
  return stripped === s.heredocActive.delim;
}

function shHeredocAdvance(s) {
  s.heredocQueue.shift();
  s.heredocActive = s.heredocQueue[0] || null;
}
