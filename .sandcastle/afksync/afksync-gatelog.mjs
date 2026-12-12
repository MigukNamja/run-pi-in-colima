import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function readGateLog(logPath) {
  assert(typeof logPath === "string" && logPath.length > 0, `readGateLog reads the whole captured gate log at ${JSON.stringify(logPath)}; the path names the file the gate command just wrote inside the worktree's tmp/`);
  try {
    const text = readFileSync(logPath, "utf8");
    assert(typeof text === "string", `readGateLog read ${logPath} and got ${typeof text}; a refusal carries the gate's output as text`);
    return text;
  } catch {
    return "";
  }
}

export function tailOf(logPath, maxLines = 40) {
  assert(Number.isInteger(maxLines) && maxLines > 0, `tailOf keeps the last ${maxLines} lines of the gate log for the refusal's captured output; a bound that is not a whole number above 0 hands the repair session nothing to read`);
  try {
    const tail = readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-maxLines).join("\n");
    assert(tail.split("\n").length <= maxLines, `tailOf returned ${tail.split("\n").length} lines against a ${maxLines}-line bound, so the refusal would carry more captured output than the bound it is printed under`);
    return tail;
  } catch {
    return "(no captured output)";
  }
}

const FAILED_LINE = /^\s*failed:\s*(.+?)\s*$/m;
const SECTION_LINES = 60;

export function failedStepNames(text) {
  assert(text === undefined || typeof text === "string", `failedStepNames reads the failing step names out of the gate log's text, which arrived as ${typeof text}`);
  const m = FAILED_LINE.exec(String(text ?? ""));
  const names = m ? m[1].split(/\s*,\s*/).filter(Boolean) : [];
  assert(names.every((n) => typeof n === "string" && n.length > 0), `failedStepNames named ${JSON.stringify(names)} as the failing steps; a blank name would send the refusal looking for a log section that cannot exist`);
  return names;
}

export function stepSection(text, name) {
  assert(typeof name === "string" && name.length > 0, `stepSection looks for the "== <name>" header of step ${JSON.stringify(name)} in the gate log; an empty name would match a header that is not a step`);
  const lines = String(text ?? "").split("\n");
  const start = lines.findIndex((l) => l.trim() === `== ${name}`);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^\s*== \S/.test(l));
  if (end < 0) end = lines.length;
  const body = lines.slice(start, end);
  while (body.length > 0 && body[body.length - 1].trim() === "") body.pop();
  const out = body.length > SECTION_LINES ? [body[0], "...", ...body.slice(-(SECTION_LINES - 2))].join("\n") : body.join("\n");
  assert(out.split("\n").length <= SECTION_LINES, `stepSection relayed ${out.split("\n").length} lines of ${name}'s own output against the ${SECTION_LINES}-line bound a refusal's captured output is printed under`);
  return out;
}

export function failingStepSections(text) {
  assert(text === undefined || typeof text === "string", `failingStepSections cuts the failing steps' own output out of the gate log's text, which arrived as ${typeof text}`);
  const sections = failedStepNames(text)
    .map((name) => stepSection(text, name))
    .filter(Boolean);
  assert(sections.every((s) => s.length > 0), `failingStepSections collected ${sections.length} section(s) and one of them is blank, so the refusal would claim a failing step's output it never relayed`);
  return sections.join("\n\n");
}
