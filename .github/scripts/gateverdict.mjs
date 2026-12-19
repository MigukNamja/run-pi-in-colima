#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const STATUSES = ["pass", "fail", "skip", "infra-error"];
export const FAILURE_CLASSES = ["code", "infra", "unknown"];

export function verdict({ gate, status, reason = "", items = [], failureClass = null }) {
  assert(typeof gate === "string" && gate.length > 0, `verdict names ${JSON.stringify(gate)} as its gate, and zanityVerdict, skipVerdict and zanityledger all name the gate, so a record without one is unattributable in the log`);
  assert(Array.isArray(items), `verdict carries ${JSON.stringify(items)} as items, and a reader parses that array back out of the line; anything else is a record nobody can read`);
  if (!STATUSES.includes(status)) throw new Error(`gate verdict status ${status} is not one of ${STATUSES.join(", ")}`);
  if (failureClass !== null && !FAILURE_CLASSES.includes(failureClass)) throw new Error(`gate verdict class ${failureClass} is not one of ${FAILURE_CLASSES.join(", ")}`);
  if ((status === "skip" || status === "infra-error") && !reason) throw new Error(`a ${status} verdict needs a reason`);
  return { gate, status, reason, failureClass, items };
}

export function zanityVerdict(report) {
  const findings = report && Array.isArray(report.findings) ? report.findings : null;
  if (!findings) return verdict({ gate: "zanity", status: "infra-error", reason: "zanity printed no findings array", failureClass: "infra" });
  const items = [];
  for (const f of findings) {
    if (f.classification !== "new") continue;
    const path = f.path;
    const rule = f.rule;
    assert(typeof path === "string" && path.length > 0, `zanityVerdict reports the file of a new finding as ${JSON.stringify(path)}, and a finding with no path is one a reader cannot act on`);
    assert(typeof rule === "string" && rule.length > 0, `zanityVerdict reports the rule of the ${JSON.stringify(path)} finding as ${JSON.stringify(rule)}, and a finding whose rule is blank names nothing a reader can look up`);
    items.push({ path, line: f.line, severity: f.severity, rule, message: f.message, fix: f.fix });
  }
  if (items.length === 0) return verdict({ gate: "zanity", status: "pass" });
  return verdict({ gate: "zanity", status: "fail", reason: `${items.length} new finding(s)`, items, failureClass: "code" });
}

export function zanityProdVerdict(report, failed) {
  const findings = report && Array.isArray(report.findings) ? report.findings : null;
  if (!findings) return verdict({ gate: "zanity", status: "infra-error", reason: "zanity printed no findings array", failureClass: "infra" });
  const items = [];
  for (const f of findings) {
    if (f.severity !== "error") continue;
    const path = f.path;
    const rule = f.rule;
    assert(typeof path === "string" && path.length > 0, `zanityProdVerdict reports the file of an error as ${JSON.stringify(path)}, and an error with no path is one a reader cannot act on`);
    assert(typeof rule === "string" && rule.length > 0, `zanityProdVerdict reports the rule of the ${JSON.stringify(path)} error as ${JSON.stringify(rule)}, and an error whose rule is blank names nothing a reader can look up`);
    items.push({ path, line: f.line, severity: f.severity, rule, message: f.message, fix: f.fix });
  }
  if (items.length > 0) return verdict({ gate: "zanity", status: "fail", reason: `${items.length} --production error(s), which no baseline entry covers`, items, failureClass: "code" });
  if (!failed) return verdict({ gate: "zanity", status: "pass" });
  return verdict({ gate: "zanity", status: "infra-error", reason: "the run failed and reported no error-severity finding, so its exit and its report disagree", failureClass: "infra" });
}

export function skipVerdict(gate, reasons) {
  assert(Array.isArray(reasons), `skipVerdict joins ${JSON.stringify(reasons)} into the reason its readers read, and zanityledger hands it the skipped layers as an array`);
  for (const why of reasons) {
    assert(typeof why === "string" && why.length > 0, `skipVerdict joined ${JSON.stringify(why)} into the reason of a ${gate} skip, and a blank entry reads as a layer that skipped for no reason`);
  }
  return verdict({ gate, status: "skip", reason: reasons.join("; ") });
}

export const VERDICT_PREFIX = "gate-verdict: ";

const invokedDirectly = (arg) => {
  assert(typeof arg === "string" && arg !== "", `invokedDirectly was handed ${JSON.stringify(arg)} as the command line that started this file, and a non-text argv entry names no path to resolve, so the guard would refuse the very run that asked for it`);
  try {
    const resolved = import.meta.url === pathToFileURL(realpathSync(arg)).href;
    assert(typeof resolved === "boolean", `invokedDirectly resolved ${JSON.stringify(arg)} to ${JSON.stringify(resolved)}, which is not a boolean, so a caller branching on it would be branching on a value with no truth of its own`);
    return resolved;
  } catch {
    return false;
  }
};

export const render = (v) => {
  assert(typeof v === "object" && v !== null, `render writes ${JSON.stringify(v)}, and its two callers hand it a verdict record; a non-object would serialise to a line no reader can parse back`);
  assert(STATUSES.includes(v.status), `render serialises status ${JSON.stringify(v.status)}, and the reader of the gate line takes the exit code and the meaning of the run from that field`);
  return `${VERDICT_PREFIX}${JSON.stringify(v)}`;
};

if (invokedDirectly(process.argv[1]) && (process.argv[2] === "--reason" || process.argv[2] === "--is-skip")) {
  const mode = process.argv[2];
  let last = null;
  try {
    const file = process.argv[3];
    assert(typeof file === "string" && file !== "", `${mode} reads a log file named on its argument, and without one there is no log to read`);
    const lines = readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.startsWith(VERDICT_PREFIX)) continue;
      let v = null;
      try { v = JSON.parse(line.slice(VERDICT_PREFIX.length)); } catch { throw new Error(`${file}:${i + 1} carries a ${VERDICT_PREFIX.trim()} line whose json does not parse`); }
      if (v === null || typeof v !== "object" || !STATUSES.includes(v.status)) {
        throw new Error(`${file}:${i + 1} carries a status outside ${STATUSES.join(", ")}`);
      }
      last = v;
    }
  } catch (err) {
    process.stderr.write(`gateverdict: ${err.message}\n`);
    process.exit(2);
  }
  if (mode === "--reason") {
    process.stdout.write(last !== null && typeof last.reason === "string" ? last.reason : "");
    process.exit(0);
  }
  process.exit(last !== null && last.status === "skip" ? 0 : 1);
}

if (invokedDirectly(process.argv[1]) && (process.argv[2] === "zanity" || process.argv[2] === "zanity-prod")) {
  let report = null;
  try { report = JSON.parse(readFileSync(0, "utf8")); } catch { report = null; }
  const v = process.argv[2] === "zanity-prod" ? zanityProdVerdict(Array.isArray(report) ? { findings: report } : report, Number(process.argv[3] ?? 0) !== 0) : zanityVerdict(report);
  process.stdout.write(`${render(v)}\n`);
  process.exit(v.status === "pass" ? 0 : 1);
}
