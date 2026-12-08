#!/usr/bin/env node
import { readFileSync } from "node:fs";

export const STATUSES = ["pass", "fail", "skip", "infra-error"];
export const FAILURE_CLASSES = ["code", "infra", "unknown"];

export function verdict({ gate, status, reason = "", items = [], failureClass = null }) {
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
    .map((f) => ({ path: f.path, line: f.line, severity: f.severity, rule: f.rule, message: f.message, fix: f.fix }));
  if (items.length === 0) return verdict({ gate: "zanity", status: "pass" });
  return verdict({ gate: "zanity", status: "fail", reason: `${items.length} new finding(s)`, items, failureClass: "code" });
}

export function skipVerdict(gate, reasons) {
  return verdict({ gate, status: "skip", reason: reasons.join("; ") });
}

export const VERDICT_PREFIX = "gate-verdict: ";
export const render = (v) => `${VERDICT_PREFIX}${JSON.stringify(v)}`;

if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === "zanity") {
  let report = null;
  try { report = JSON.parse(readFileSync(0, "utf8")); } catch { report = null; }
  const v = zanityVerdict(report);
  process.stdout.write(`${render(v)}\n`);
  process.exit(v.status === "pass" ? 0 : 1);
}
