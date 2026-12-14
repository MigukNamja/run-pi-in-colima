import { test } from "node:test";
import assert from "node:assert/strict";
import { ROOT, SMOKE, REPROVISION, smoke, reprovision } from "../../harness/lib/e2esmokepaths.mjs";

test("the smoke invokes the re-provision scenario as its final step, handing over fixture, HOME, and both image tags", () => {
  const s = smoke();
  assert.match(
    s,
    /E2E_FIXTURE="\$FIXTURE" E2E_HOME="\$SMOKE_HOME" E2E_IMG_TUI="\$IMG_TUI" E2E_IMG_AFK="\$IMG_AFK"/,
    "the full handoff: fixture path, throwaway HOME, both built image tags",
  );
  assert.match(s, /bash "\$ROOT\/test\/e2e\/reprovision\.sh" \|\| fail/, "a scenario failure fails the smoke");
  assert.match(s, /step "5\/6 re-provision scenario/, "the scenario has its own named step in the smoke's run order");
  const invokeAt = s.indexOf("reprovision.sh");
  const passAt = s.lastIndexOf("E2E SMOKE: PASS");
  assert.ok(passAt > invokeAt, "the scenario runs before the smoke's pass line — the last provisioning step");
});

test("the re-provision scenario asserts the full idempotency byte-contract", () => {
  const s = reprovision();
  assert.match(s, /HOME="\$E2E_HOME" RPI_PROXY_STORE_DIR="\$E2E_PROXY_STORE_DIR" bash "\$INSTALLER" "\$E2E_FIXTURE"/, "the same installer re-runs under the same throwaway HOME + the migrated store (the smoke's 3b store, handed over)");
  assert.match(s, /E2E_REPROVISION_CANARY/, "the create-once canary is injected into .env");
  assert.match(s, /cmp -s "\$SNAP\/\$artifact" "\$E2E_FIXTURE\/\$artifact"/, "every snapshotted artifact is byte-compared");
  assert.match(s, /show_diff "\$SNAP\/\$artifact" "\$E2E_FIXTURE\/\$artifact"/, "the first violation prints a diff naming the artifact");
  assert.match(s, /diff -u "\$1" "\$2"/, "the helper diffs both paths it is handed, so the diff still names the artifact rather than only one side");
  assert.ok(
    s.includes("models\\.json: unchanged — provider set still"),
    "the legacy branch of the re-provisioning report still expects the collapsed unchanged line",
  );
  assert.ok(
    s.includes("preserved — the credential-proxy store is live") && s.includes("proxy mode: provider values live in the store"),
    "the proxy branch of the re-provisioning report expects models.json preserved + the installer's proxy-mode line — 5/6 must pass in proxy mode, not by legacy fall-through",
  );
  assert.match(s, /is up to date — skipping build/, "both image builds must be skipped on re-provision (log-asserted)");
  assert.match(s, /E2E REPROVISION: PASS — idempotent re-provision/, "a named pass line in the smoke's house style");
  assert.ok(!s.includes("--skip-build"), "the re-provision is the real installer path too");
});

test("the scenario snapshots exactly the smoke's checklist artifacts, plus .env (drift guard)", () => {
  const s = smoke();
  const r = reprovision();
  const start = s.indexOf("for artifact in");
  const end = s.indexOf("; do", start);
  const list = s
    .slice(start + "for artifact in".length, end)
    .replace(/\\\n\s*/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  assert.ok(list.length >= 10, `the smoke's artifact checklist parses (${list.length} artifacts)`);
  for (const a of list) {
    assert.ok(r.includes(a), `the scenario must snapshot the checklist artifact: ${a}`);
  }
  assert.match(r, /\.sandcastle\/\.env/, ".env is snapshotted byte-for-byte alongside the checklist");
});

test("the smoke probes BOTH images, the credential helper's github.com-only rule, and cleans up", () => {
  const s = smoke();
  assert.match(s, /credential\.helper.*= sandcastle/, "credential helper configured in the AFK image");
  assert.match(s, /host=github\.com.*git credential fill.*password=e2e-probe/s, "helper answers github.com from GH_TOKEN");
  assert.match(s, /host=example\.com.*git credential fill/s, "helper probed against a non-github host too");
  assert.match(s, /trap cleanup EXIT/, "cleanup is trap-anchored (crash-safe)");
  assert.match(s, /docker rmi -f "\$IMG_TUI"/, "interactive image removed on exit");
  assert.match(s, /docker rmi -f "\$IMG_AFK"/, "AFK image removed on exit");
  assert.match(s, /rm -rf "\$WORK"/, "fixture + throwaway HOME removed on exit");
  assert.match(s, /a leftover image must not survive the run/, "the reuse hazard is documented where the rmi lives");
});

test("the smoke carries no key material — runtime-generated hex, nothing to allowlist or rotate", () => {
  const s = smoke();
  assert.match(s, /GREENPT_API_KEY=%s/, "the .env values are printf substitutions, not literals");
  assert.match(s, /-N16 -tx1 \/dev\/urandom/, "key material generated at runtime");
  assert.ok(!/sk-[A-Za-z0-9_-]{20,}/.test(s), "no secret-shaped literal in the script");
  assert.ok(!/ghp_[A-Za-z0-9]{20,}/.test(s), "no token-shaped literal in the script");
  assert.match(s, /never stored, never echoed/, "the header states the key-material posture");
});
