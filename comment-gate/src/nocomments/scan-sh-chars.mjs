/**
 * scan-sh-chars.mjs — the shell character classes every scan-sh sibling
 * shares: whitespace, metacharacters, and the specials that open quotes,
 * expansions and comments.
 */

import assert from "node:assert/strict";

export function isShSpace(c) {
  assert(typeof c === "string", `the space class read ${typeof c}, not a character — the shell walk classifies one code unit of the script at a time`);
  assert(c.length <= 1, `the space class read ${JSON.stringify(c)}, wider than one code unit — a wider string matches no class, and the word tracking the walk keeps would silently reset`);
  return c === " " || c === "\t" || c === "\r";
}

export function isShMetachar(c) {
  assert(typeof c === "string", `the metacharacter class read ${typeof c}, not a character — the shell walk and isShSpecial classify one code unit at a time`);
  assert(c.length <= 1, `the metacharacter class read ${JSON.stringify(c)}, wider than one code unit — a wider string tests the whole value against the separator set instead of the character`);
  return "|&;()<>".includes(c);
}

export function isShSpecial(c) {
  assert(typeof c === "string", `the special class read ${typeof c}, not a character — shCodeStep classifies one code unit of the script at a time`);
  assert(c.length <= 1, `the special class read ${JSON.stringify(c)}, wider than one code unit — a wider string matches no opener, and the character routes past the specials into the word step`);
  return isShMetachar(c) || "#\\'\"$`".includes(c);
}
