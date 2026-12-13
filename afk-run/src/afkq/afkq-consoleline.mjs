import assert from "node:assert/strict";

export const CONSOLE_COLS = 80;

export function fitLine(line, cols = CONSOLE_COLS) {
  assert(Number.isInteger(cols) && cols > 1, `fitLine cuts a banner to ${cols} columns for a console ${CONSOLE_COLS} wide and was handed ${JSON.stringify(cols)}; a width that is not a whole number above 1 slices every line to nothing`);
  const chars = [...String(line).replace(/\s*\n\s*/g, " ")];
  const out = chars.length <= cols ? chars.join("") : `${chars.slice(0, cols - 1).join("")}…`;
  assert(out.length <= cols, `fitLine returned ${out.length} characters for a ${cols}-column line, so the banner would run past the width the console reserves`);
  return out;
}

export function indented(text) {
  const src = String(text);
  const lines = src.split("\n").map((l) => `    ${l}`);
  assert(lines.every((l) => l.startsWith("    ")), `indented relayed ${JSON.stringify(src)} with a line that does not open with the four spaces the console's relay indent is pinned at, so the body would not read as the guide's`);
  assert(lines.length === src.split("\n").length, `indented relayed a ${src.split("\n").length}-line body as ${lines.length} lines, so the guide's own line breaks would be lost from the relay`);
  return lines.join("\n");
}

export function fitLines(line, cols = CONSOLE_COLS) {
  const flat = String(line).replace(/\s*\n\s*/g, " ");
  const fit = fitLine(flat, cols);
  const out = fit === flat ? [flat] : [fit, indented(flat)];
  assert(out.every((l, i) => i === 0 || l.startsWith("    ")), `fitLines wrapped ${JSON.stringify(flat)} into ${out.length} lines and a tail that does not open with the console's relay indent reads as a new banner`);
  assert(fit.length <= cols, `fitLines handed the ${cols}-column console ${fit.length} characters, so the notice would wrap on its own`);
  return out;
}

export function fitBlock(text, cols = CONSOLE_COLS) {
  assert(Number.isInteger(cols) && cols > 1, `fitBlock cuts a block's first line to ${cols} columns and was handed ${JSON.stringify(cols)}`);
  const [first, ...rest] = String(text).split("\n");
  const head = fitLines(first, cols);
  assert(head.length <= 2, `fitBlock's head became ${head.length} lines out of ${JSON.stringify(first)}; a head is the fitted line plus at most its indented relay`);
  return [...head, ...rest].join("\n");
}
