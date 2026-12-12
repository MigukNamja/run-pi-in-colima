#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
  if (!report || !Array.isArray(report.findings)) {
    return verdict({ gate: "zanity", status: "infra-error", reason: "zanity printed no findings array", failureClass: "infra" });
  }
  const items = report.findings
    .filter((f) => f.classification === "new")
    .map((f) => {
      assert(typeof f.path === "string" && f.path.length > 0, `zanityVerdict reports the file of a new finding as ${JSON.stringify(f.path)}, and a finding with no path is one a reader cannot act on`);
      assert(typeof f.rule === "string" && f.rule.length > 0, `zanityVerdict reports the rule of the ${JSON.stringify(f.path)} finding as ${JSON.stringify(f.rule)}, and a finding whose rule is blank names nothing a reader can look up`);
      return { path: f.path, line: f.line, severity: f.severity, rule: f.rule, message: f.message, fix: f.fix };
    });
  if (items.length === 0) return verdict({ gate: "zanity", status: "pass" });
  return verdict({ gate: "zanity", status: "fail", reason: `${items.length} new finding(s)`, items, failureClass: "code" });
}

export function skipVerdict(gate, reasons) {
  assert(Array.isArray(reasons), `skipVerdict joins ${JSON.stringify(reasons)} into the reason its readers read, and zanityledger hands it the skipped layers as an array`);
  for (const why of reasons) {
    assert(typeof why === "string" && why.length > 0, `skipVerdict joined ${JSON.stringify(why)} into the reason of a ${gate} skip, and a blank entry reads as a layer that skipped for no reason`);
  }
  return verdict({ gate, status: "skip", reason: reasons.join("; ") });
}

export const VERDICT_PREFIX = "gate-verdict: ";
export const render = (v) => {
  assert(typeof v === "object" && v !== null, `render writes ${JSON.stringify(v)}, and its two callers hand it a verdict record; a non-object would serialise to a line no reader can parse back`);
  assert(STATUSES.includes(v.status), `render serialises status ${JSON.stringify(v.status)}, and the reader of the gate line takes the exit code and the meaning of the run from that field`);
  return `${VERDICT_PREFIX}${JSON.stringify(v)}`;
};

if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === "zanity") {
  let report = null;
  try { report = JSON.parse(readFileSync(0, "utf8")); } catch { report = null; }
  const v = zanityVerdict(report);
  process.stdout.write(`${render(v)}\n`);
  process.exit(v.status === "pass" ? 0 : 1);
}
