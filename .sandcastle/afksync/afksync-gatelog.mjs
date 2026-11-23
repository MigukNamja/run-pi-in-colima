import { readFileSync } from "node:fs";

export function readGateLog(logPath) {
  try {
    return readFileSync(logPath, "utf8");
  } catch {
    return "";
  }
}

export function tailOf(logPath, maxLines = 40) {
  try {
    return readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-maxLines).join("\n");
  } catch {
    return "(no captured output)";
  }
}

const FAILED_LINE = /^\s*failed:\s*(.+?)\s*$/m;
const SECTION_LINES = 60;

export function failedStepNames(text) {
  const m = FAILED_LINE.exec(String(text ?? ""));
  return m ? m[1].split(/\s*,\s*/).filter(Boolean) : [];
}

export function stepSection(text, name) {
  const lines = String(text ?? "").split("\n");
  const start = lines.findIndex((l) => l.trim() === `== ${name}`);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^\s*== \S/.test(l));
  if (end < 0) end = lines.length;
  const body = lines.slice(start, end);
  while (body.length > 0 && body[body.length - 1].trim() === "") body.pop();
  return body.length > SECTION_LINES ? [body[0], "...", ...body.slice(-(SECTION_LINES - 2))].join("\n") : body.join("\n");
}

export function failingStepSections(text) {
  return failedStepNames(text)
    .map((name) => stepSection(text, name))
    .filter(Boolean)
    .join("\n\n");
}
