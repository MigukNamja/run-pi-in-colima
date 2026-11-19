import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { defaultFreeIdsGate, freeIdsMisconfigRefusal, freeIdsCliPath, runFreeIdsGate } = await import("../src/afksync/afksync-freeids.mjs");
const { LANDING_GATES } = await import("../src/afksync.mjs");
const { mergeBlockedLabel } = await import("../src/afksync/afksync-base.mjs");

function fixture(text) {
  const dir = mkdtempSync(join(tmpdir(), "freeids-gate-"));
  const git = (args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.invalid"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "mod.mjs"), text);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "m"]);
  return { dir, tree: git(["rev-parse", "HEAD^{tree}"]).trim(), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const sink = () => ({ text: "", write(s) { this.text += s; } });

test("#874 the gate is registered in the publish phase before the coverage gate, routed ready-for-agent, with its default bound", () => {
  const ids = LANDING_GATES.map((g) => g.id);
  assert.ok(ids.indexOf("freeids") > ids.indexOf("suite") && ids.indexOf("freeids") < ids.indexOf("coverage"));
  const gate = LANDING_GATES.find((g) => g.id === "freeids");
  assert.equal(gate.phase, "publish");
  assert.equal(gate.refusalKind, "freeids");
  assert.equal(mergeBlockedLabel("freeids"), "ready-for-agent");
  assert.equal(gate.defaults({}).timeoutSecs, 30);
  assert.equal(defaultFreeIdsGate({ AFK_FREEIDS_TIMEOUT_SECS: "7" }).timeoutSecs, 7);
  assert.equal(defaultFreeIdsGate({ AFK_FREEIDS_TIMEOUT_SECS: "nope" }).timeoutSecs, 30);
  assert.match(freeIdsCliPath(), /freeids\.mjs$/);
});

test("#874 a tree whose names all resolve passes and says so", async () => {
  const h = fixture("import { join } from \"node:path\";\nexport const p = join(\"a\", \"b\");\n");
  try {
    const out = sink();
    assert.equal(await runFreeIdsGate({ root: h.dir, tree: h.tree, gate: defaultFreeIdsGate({}), out }), null);
    assert.match(out.text, /judged the landing's free identifiers — 1 judged \.mjs module/);
  } finally {
    h.cleanup();
  }
});

test("#874 a planted unimported name refuses as freeids and names the file, line and name", async () => {
  const h = fixture("export function pick(a) {\n  return a ? 1 : spawnSync(\"git\");\n}\n");
  try {
    const refusal = await runFreeIdsGate({ root: h.dir, tree: h.tree, gate: defaultFreeIdsGate({}), out: sink() });
    assert.equal(refusal.kind, "freeids");
    assert.match(refusal.detail, /mod\.mjs:2 spawnSync/);
    assert.match(refusal.repair, /never declared, imported or provided/);
  } finally {
    h.cleanup();
  }
});

test("#874 a checker that cannot produce a verdict refuses — an unresolvable tree, a misconfigured bound — never passes", async () => {
  const h = fixture("export const ok = 1;\n");
  try {
    const refusal = await runFreeIdsGate({ root: h.dir, tree: "0".repeat(40), gate: defaultFreeIdsGate({}), out: sink() });
    assert.equal(refusal.kind, "freeids");
    assert.match(refusal.detail, /no verdict/);
    assert.match(refusal.repair, /did-not-run outcome is a failure/);
    assert.equal(freeIdsMisconfigRefusal({}).kind, "freeids");
    assert.equal((await runFreeIdsGate({ root: h.dir, tree: h.tree, gate: {}, out: sink() })).detail, "free-identifier gate misconfigured");
  } finally {
    h.cleanup();
  }
});
