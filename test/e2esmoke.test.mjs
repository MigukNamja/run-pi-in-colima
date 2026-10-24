// #195 — the docker-gated E2E provisioning smoke, pinned by static shape
// tests. The smoke itself (test/e2e/smoke.sh) is deliberately NOT part of
// npm test: it pulls images and installs packages (networked by design), so
// the offline contract must never pick it up. What CAN be pinned offline is
// pinned here:
//
//   - the smoke's skip contract: docker-gated, named reason, exit 0 (the
//     #191 pattern — a skip names itself; this file's own suite ran the
//     skip path for real on the docker-less authoring host);
//   - the provisioning contract it exercises: the REAL bin/init-repo.sh,
//     never --skip-build, both runner files' tags parsed, BOTH images
//     probed, the ADR-0012 credential helper proven github.com-only, full
//     cleanup (rmi + fixture removal) on a trap;
//   - no key material in the script: key literals would need a gitleaks
//     allowlist and a rotation story; the smoke generates hex at runtime;
//   - the workflow file: workflow_dispatch ONLY (a new trigger shape must
//     never leak into push/PR — test.yml stays byte-for-byte the offline
//     contract), no secrets, generous timeout, pinned checkout;
//   - isolation: package.json's test glob stays top-level-only, so the
//     opt-in path cannot ride along into the offline suite.
//
// Misses: the live provisioning run itself (docker-gated; the workflow
// dispatch on a runner or the host wizard locally is the verification) and
// actionlint's expression lint (no binary in the suite — the same policy as
// workflowlint.test.mjs; the dedicated lint workflows cover it in CI).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SMOKE = join(ROOT, "test", "e2e", "smoke.sh");
const WIZARD = join(ROOT, "test", "e2e", "host-wizard.sh");
const WORKFLOW = join(ROOT, ".github", "workflows", "e2e-smoke.yml");
const TEST_YML = join(ROOT, ".github", "workflows", "test.yml");

const smoke = () => readFileSync(SMOKE, "utf8");
const wizard = () => readFileSync(WIZARD, "utf8");
const workflow = () => readFileSync(WORKFLOW, "utf8");

test("the smoke and wizard exist, are executable, and parse as bash", () => {
  for (const f of [SMOKE, WIZARD]) {
    assert.ok(statSync(f).mode & 0o111, `must be executable: ${f}`);
    const r = spawnSync("bash", ["-n", f], { encoding: "utf8" });
    assert.equal(r.status, 0, `bash -n must pass for ${f}: ${r.stderr}`);
  }
});

test("the smoke skips with the named reason and exit 0 when docker is unavailable", () => {
  const s = smoke();
  assert.match(
    s,
    /skip: docker unavailable \(CLI or daemon\) — the E2E smoke needs a running docker \(colima\)/,
    "the named skip reason (#191 pattern: a skip names itself)",
  );
  // The skip path must be the docker-gate's exit, before any provisioning.
  const gate = s.slice(s.indexOf("if ! have docker"), s.indexOf("for tool in node"));
  assert.match(gate, /exit 0/, "the docker-absent path exits 0 — never a failure, never a pass masquerade");
  assert.match(gate, /docker info/, "a dead daemon counts as unavailable, not just a missing CLI");
});

test("the smoke runs the REAL installer, both slices, never --skip-build", () => {
  const s = smoke();
  assert.match(s, /bash "\$INSTALLER" "\$FIXTURE"/, "provisions via bin/init-repo.sh itself");
  assert.ok(!s.includes("--skip-build"), "the E2E point is the real builds; --skip-build would hollow it out");
  assert.match(s, /\.sandcastle\/Dockerfile\.afk/, "the AFK image is part of the contract (both slices)");
  assert.match(s, /image_tag_from_runner .sandcastle\/tui\.mts/, "interactive tag parsed from its runner file");
  assert.match(s, /image_tag_from_runner .sandcastle\/main\.mts/, "AFK tag parsed from its runner file");
});

test("the smoke probes BOTH images, the credential helper's github.com-only rule, and cleans up", () => {
  const s = smoke();
  assert.match(s, /credential\.helper.*= sandcastle/, "ADR-0012: helper configured in the AFK image");
  assert.match(s, /host=github\.com.*git credential fill.*password=e2e-probe/s, "helper answers github.com from GH_TOKEN");
  assert.match(s, /host=example\.com.*git credential fill/s, "helper probed against a non-github host too");
  assert.match(s, /trap cleanup EXIT/, "cleanup is trap-anchored (crash-safe)");
  assert.match(s, /docker rmi -f "\$IMG_TUI"/, "interactive image removed on exit");
  assert.match(s, /docker rmi -f "\$IMG_AFK"/, "AFK image removed on exit");
  assert.match(s, /rm -rf "\$WORK"/, "fixture + throwaway HOME removed on exit");
  // A leftover tagged image would be silently REUSED by docker, not rebuilt —
  // the cleanup is what keeps every run honest.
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

test("the smoke documents its offline-contract exemption up front", () => {
  assert.match(smoke(), /NOT offline/, "the header names the exemption — opt-in, never push/PR CI");
});

test("the wizard walks the colima steps, states duration and output, and runs the smoke", () => {
  const w = wizard();
  assert.match(w, /colima start/, "the daemon step is colima start (the repo-standard host path)");
  assert.match(w, /brew install colima docker/, "the one-time install hint");
  assert.match(w, /docker info/, "the verification step");
  assert.match(w, /host-wizard|smoke\.sh/, "hands off to the smoke");
  assert.match(w, /first run 5-15 min/, "expected duration stated (issue scope)");
  assert.match(w, /E2E SMOKE: PASS/, "expected output stated");
  // Piped invocation = plain runbook, exit 0: pasting it into a ticket is
  // equivalent to running it.
  assert.match(w, /! -t 0/, "the non-interactive branch exists");
  const nb = w.slice(w.indexOf("if [[ ! -t 0 ]]"), w.indexOf("ask() {"));
  assert.match(nb, /exit 0/, "the runbook branch is informational (exit 0)");
});

test("the workflow is workflow_dispatch-only and never leaks into the offline contract", () => {
  const w = workflow();
  const t = readFileSync(TEST_YML, "utf8");
  assert.match(w, /^on:\n  workflow_dispatch:\n/m, "manual trigger present");
  assert.ok(!/pull_request/.test(w), "no pull_request trigger — a new file must not re-shape CI");
  assert.ok(!/^  push:/m.test(w), "no push trigger");
  assert.ok(!/schedule:/.test(w), "no nightly cron (optional per the issue; dispatch-only by choice, cost + flake avoided)");
  assert.ok(!/secrets\./.test(w), "no secrets consumed — the smoke generates its own key material");
  assert.match(w, /permissions:\n  contents: read\n/, "read-only permissions");
  assert.match(w, /bash test\/e2e\/smoke\.sh/, "the job runs the smoke");
  assert.match(w, /timeout-minutes: 45/, "image builds get a generous but bounded timeout");
  // The checkout pin must match test.yml's — one pinned revision repo-wide.
  const pin = t.match(/actions\/checkout@([0-9a-f]+)/)?.[1];
  assert.ok(pin, "test.yml's checkout pin is discoverable");
  assert.ok(w.includes(`actions/checkout@${pin}`), "the same pinned checkout sha as test.yml");
  // The boundary is structural: the offline workflow never references the smoke.
  assert.ok(!t.includes("e2e"), "test.yml stays byte-for-byte the offline contract — no e2e references");
});

test("isolation: the npm-test glob cannot pick up the e2e tree, and no .test.mjs lives there", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.mjs"', "top-level glob only (this file is the e2e tree's offline sentinel)");
  const e2e = readdirSync(join(ROOT, "test", "e2e"));
  assert.ok(!e2e.some((f) => f.endsWith(".test.mjs")), `no offline-suite tests inside test/e2e (found: ${e2e})`);
  assert.ok(e2e.includes("smoke.sh") && e2e.includes("host-wizard.sh"), "the smoke + wizard ship together");
});

test("the docker-absent skip path is real: scrubbed PATH → named reason, exit 0 — on every host", () => {
  // The skip path is exercised FOR REAL by scrubbing docker out of PATH: the
  // smoke's gate then fails deterministically, offline, in milliseconds —
  // on this docker-less host AND on CI's docker-equipped runners alike. It
  // must be exactly this way: a live docker probe would either trigger the
  // real provisioning inside the offline suite, or have to skip — and the
  // CI verdict refuses any skip (#139's lesson: a skip is invisible).
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-nodocker-"));
  try {
    const r = spawnSync("/bin/bash", [SMOKE], {
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: empty, HOME: tmpdir() }, // nothing on PATH: no docker, no provisioning possible
    });
    assert.equal(r.status, 0, `the skip path must exit 0; stderr: ${r.stderr}`);
    assert.match(r.stdout ?? "", /skip: docker unavailable \(CLI or daemon\)/, "the named reason, rendered");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
