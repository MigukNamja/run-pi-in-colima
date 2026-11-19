export const CONSOLE_COLS = 80;

export function fitLine(line, cols = CONSOLE_COLS) {
  const chars = [...String(line).replace(/\s*\n\s*/g, " ")];
  return chars.length <= cols ? chars.join("") : `${chars.slice(0, cols - 1).join("")}…`;
}

export function indented(text) {
  return String(text).split("\n").map((l) => `    ${l}`).join("\n");
}

export function fitLines(line, cols = CONSOLE_COLS) {
  const flat = String(line).replace(/\s*\n\s*/g, " ");
  const fit = fitLine(flat, cols);
  return fit === flat ? [flat] : [fit, indented(flat)];
}

export function fitBlock(text, cols = CONSOLE_COLS) {
  const [first, ...rest] = String(text).split("\n");
  return [...fitLines(first, cols), ...rest].join("\n");
}
