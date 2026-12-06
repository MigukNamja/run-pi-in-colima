/**
 * Seam: the AGENTS.md ready-to-merge command against the push layer's step list.
 * A green merge check has to predict the push verdict, and the relationship holds
 * in both directions: every step the merge-time command runs must also be a step
 * `.githooks/pre-push` runs unless it is named in MERGE_EXCEPTIONS with its reason,
 * and every GATE_STEPS step must be in the merge command unless it is named in
 * PUSH_ONLY_EXCEPTIONS with its reason. #1323 landed a merge that passed health,
 * reachability, filelength and complexity and was then refused at push by ccn;
 * #1324 is the ticket that asks for this pin.
 * Both lists are read from the wiring files — AGENTS.md's own command line and the
 * hook's GATE_STEPS — so neither document ratifies its own drift, and an exception
 * that later joins the other list fails until it is deleted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const AGENTS_MD = "AGENTS.md";
const PRE_PUSH = ".githooks/pre-push";
const VERIFY_LOCAL = ".github/scripts/verify-local.sh";

const MERGE_EXCEPTIONS = new Map([
  [
    "health",
    "the push layer carries no GATE_STEPS entry for it — it runs the repowise ratchet itself, unconditionally, and skips it only when the tool is absent; the mirror's step bounds the two-sided ratchet at VERIFY_HEALTH_BATCH changed files and judges a larger range through the touched-file floor instead",
  ],
  [
    "reachability",
    "the hook never invokes it: no GATE_STEPS entry carries reachability and .githooks/pre-push names it nowhere — only the merge check and the AFK boundary's RANGE_STEPS run it, so it stays a merge-side extra",
  ],
]);

const PUSH_ONLY_EXCEPTIONS = new Map([
  [
    "suite",
    "the change-scoped battery the planner answers — minutes-long, not a static verdict a merge check copies cheaply; it stays the push layer's and the landing gate's",
  ],
  [
    "soft",
    "advisory: step_soft reports and returns 0, so it refuses no push and a merge verdict cannot miss a refusal by it",
  ],
]);

const read = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

function mergeCommandLine() {
  const text = read(AGENTS_MD);
  const start = text.indexOf("## Merging in interactive sessions");
  const end = text.indexOf("\n## ", start + 1);
  assert.ok(start > 0, `${AGENTS_MD} must carry a "## Merging in interactive sessions" section`);
  const section = text.slice(start, end < 0 ? text.length : end);
  const line = section.split("\n").find((l) => l.includes("verify-local.sh") && l.includes("--only"));
  assert.ok(line, `the "${AGENTS_MD}#merging-in-interactive-sessions" section must name a verify-local.sh command with --only steps — a merge check no reader can copy predicts nothing`);
  return line;
}

function pushSteps() {
  const m = read(PRE_PUSH).match(/GATE_STEPS=\(([^)]*)\)/);
  assert.ok(m, `${PRE_PUSH} must declare GATE_STEPS=(...) — the push layer's step list is what the merge check has to predict`);
  return m[1].split(/\s+/).filter(Boolean);
}

function mirrorSteps() {
  const m = read(VERIFY_LOCAL).match(/STEPS=\(([^)]*)\)/);
  assert.ok(m, `${VERIFY_LOCAL} must declare STEPS=(...)`);
  return m[1].split(/\s+/).filter(Boolean);
}

const mergeSteps = () => [...mergeCommandLine().matchAll(/--only[= ]([a-z]+)/g)].map((m) => m[1]);

test("the ready-to-merge command carries ccn, the step that refused a green merge at push", () => {
  const steps = mergeSteps();
  assert.ok(steps.length >= 1, `the ready-to-merge command names no step: ${mergeCommandLine()}`);
  assert.ok(
    steps.includes("ccn"),
    `the ready-to-merge command in ${AGENTS_MD} omits --only ccn, which GATE_STEPS in ${PRE_PUSH} runs — #1323 landed a merge that passed every step here and was refused at push by ccn; add --only ccn to the command`,
  );
});

test("every ready-to-merge step is a push-layer step, or a named exception carrying its reason", () => {
  const push = pushSteps();
  const mirror = mirrorSteps();
  for (const step of mergeSteps()) {
    assert.ok(
      mirror.includes(step),
      `the ready-to-merge command in ${AGENTS_MD} names "${step}", which ${VERIFY_LOCAL} does not run (its steps: ${mirror.join(", ")}) — a merge check cannot verify a step the mirror has`,
    );
    if (push.includes(step) || MERGE_EXCEPTIONS.has(step)) continue;
    assert.fail(
      `the ready-to-merge command in ${AGENTS_MD} runs "${step}", which GATE_STEPS in ${PRE_PUSH} does not (${push.join(", ")}) — a green merge verdict that cannot predict the push lands a merge the push then refuses (#1323): add --only ${step} to GATE_STEPS in ${PRE_PUSH}, or name "${step}" in MERGE_EXCEPTIONS in guards/mergesteps.test.mjs with the reason the push layer does not run it`,
    );
  }
});

test("every push-layer step is in the merge command, or is a named push-only exception", () => {
  const merge = mergeSteps();
  for (const step of pushSteps()) {
    if (merge.includes(step) || PUSH_ONLY_EXCEPTIONS.has(step)) continue;
    assert.fail(
      `GATE_STEPS in ${PRE_PUSH} runs "${step}", which the ready-to-merge command in ${AGENTS_MD} does not — the merge check no longer predicts the push for this step: add --only ${step} to the command in ${AGENTS_MD}, or name "${step}" in PUSH_ONLY_EXCEPTIONS in guards/mergesteps.test.mjs with the reason a merge check need not carry it`,
    );
  }
});

test("a named exception stays an exception — a step that joined the other list is deleted, never kept", () => {
  const push = pushSteps();
  const merge = mergeSteps();
  for (const step of MERGE_EXCEPTIONS.keys()) {
    assert.ok(
      !push.includes(step),
      `"${step}" is named in MERGE_EXCEPTIONS in guards/mergesteps.test.mjs and GATE_STEPS in ${PRE_PUSH} runs it now — delete the exception; a stale one hides a divergence the pin exists to catch`,
    );
  }
  for (const step of PUSH_ONLY_EXCEPTIONS.keys()) {
    assert.ok(
      !merge.includes(step),
      `"${step}" is named in PUSH_ONLY_EXCEPTIONS in guards/mergesteps.test.mjs and the ready-to-merge command in ${AGENTS_MD} runs it now — delete the exception; a stale one hides a divergence the pin exists to catch`,
    );
  }
});