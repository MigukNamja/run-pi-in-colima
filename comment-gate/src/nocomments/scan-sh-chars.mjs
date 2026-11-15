/**
 * scan-sh-chars.mjs — the shell character classes every scan-sh sibling
 * shares: whitespace, metacharacters, and the specials that open quotes,
 * expansions and comments.
 */

export function isShSpace(c) {
  return c === " " || c === "\t" || c === "\r";
}

export function isShMetachar(c) {
  return "|&;()<>".includes(c);
}

export function isShSpecial(c) {
  return isShMetachar(c) || "#\\'\"$`".includes(c);
}
