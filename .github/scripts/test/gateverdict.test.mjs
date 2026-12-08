import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { verdict, zanityVerdict } from "../gateverdict.mjs";

const CLI = resolve(import.meta.dirname, "../gateverdict.mjs");
const finding = (i, classification) => ({ path: `f${i}.mjs`, line: i, severity: "warning", rule: "r", message: "m", fix: "x", classification });

test("a baseline of 30 existing findings and one new one yields exactly the new one", () => {
  const findings = Array.from({ length: 30 }, (_, i) => finding(i, "existing"));
  findings.push(finding(99, "new"));
  const v = zanityVerdict({ findings });
  assert.equal(v.status, "fail");
  assert.equal(v.failureClass, "code");
  assert.deepEqual(v.items.map((i) => i.path), ["f99.mjs"]);
});

test("only existing findings is a pass and unreadable output is an infra error", () => {
  assert.equal(zanityVerdict({ findings: [finding(1, "existing")] }).status, "pass");
  assert.equal(zanityVerdict({}).status, "infra-error");
});

test("a skip or infra error without a reason is refused and an unknown status is refused", () => {
  assert.throws(() => verdict({ gate: "g", status: "skip" }), /needs a reason/);
  assert.throws(() => verdict({ gate: "g", status: "maybe" }), /not one of/);
  assert.equal(verdict({ gate: "g", status: "skip", reason: "no server" }).status, "skip");
});

test("the cli prints one verdict line from stdin and exits 1 on a new finding", () => {
  const input = JSON.stringify({ findings: [finding(1, "existing"), finding(2, "new")] });
  const r = spawnSync("node", [CLI, "zanity"], { input, encoding: "utf8" });
  assert.equal(r.status, 1);
  const v = JSON.parse(r.stdout.replace(/^gate-verdict: /, ""));
  assert.equal(v.items.length, 1);
});
