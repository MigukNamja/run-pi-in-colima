import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SMOKE, WIZARD, REPROVISION, smoke, wizard, reprovision, e2eParts } from "../../harness/lib/e2esmokepaths.mjs";

test("the smoke, wizard, and re-provision scenario exist, are executable, and parse as bash", () => {
  for (const f of [SMOKE, WIZARD, REPROVISION]) {
    assert.ok(statSync(f).mode & 0o111, `must be executable: ${f}`);
    for (const part of e2eParts(f)) {
      const r = spawnSync("bash", ["-n", part], { encoding: "utf8" });
      assert.equal(r.status, 0, `bash -n must pass for ${f}, whose part ${part} does not: ${r.stderr}`);
    }
  }
});

test("docker absence forks on RPI_E2E: the human run skips with the named reason and exit 0, the gate's run (RPI_E2E=1) exits 1 — a did-not-run outcome is a failure, never a skip (#543)", () => {
  const s = smoke();
  assert.match(
    s,
    /skip: docker unavailable \(CLI or daemon\) — the E2E smoke needs a running docker \(colima\)/,
    "the named skip reason (#191 pattern: a skip names itself) — kept for the human path",
  );
  const gate = s.slice(s.indexOf("if ! have docker"), s.indexOf("for tool in node"));
  assert.match(gate, /exit 0/, "the human path (no RPI_E2E) exits 0 — never a failure, never a pass masquerade");
  assert.match(gate, /docker info/, "a dead daemon counts as unavailable, not just a missing CLI");
  assert.match(gate, /RPI_E2E/, "the discriminator is the rung-4 marker the deep gate itself sets");
  assert.match(gate, /exit 1/, "under RPI_E2E=1 the same absence exits 1 — a machine with no daemon must fail the gate, not report the deepest check as passed");
  assert.match(gate, /\$E2E_GATE_REFUSAL/, "the gate path prints its own named refusal, not the skip line");
  assert.match(s, /E2E_GATE_REFUSAL="ERROR: docker unavailable \(CLI or daemon\).*did-not-run outcome is a failure, never a skip/, "the refusal names the rule it enforces");
});

test("the smoke runs the REAL installer, both slices, never --skip-build", () => {
  const s = smoke();
  assert.match(s, /bash "\$INSTALLER" "\$FIXTURE"/, "provisions via bin/init-repo.sh itself");
  assert.ok(!s.includes("--skip-build"), "the E2E point is the real builds; --skip-build would hollow it out");
  assert.match(s, /\.sandcastle\/Dockerfile\.afk/, "the AFK image is part of the contract (both slices)");
  assert.match(s, /image_tag_from_runner .sandcastle\/tui\.mts/, "interactive tag parsed from its runner file");
  assert.match(s, /image_tag_from_runner .sandcastle\/main\.mts/, "AFK tag parsed from its runner file");
});

test("the HOME-swapping provision calls pin DOCKER_CONFIG — the docker context lives in ~/.docker, which the throwaway HOME hides", () => {
  const pin = 'DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"';
  for (const [s, swap, label] of [
    [smoke(), 'HOME="$SMOKE_HOME" bash "$INSTALLER"', "test/e2e/smoke.sh"],
    [reprovision(), 'HOME="$E2E_HOME" RPI_PROXY_STORE_DIR', "test/e2e/reprovision.sh"],
  ]) {
    const pinAt = s.indexOf(pin);
    const swapAt = s.indexOf(swap);
    assert.ok(pinAt >= 0, `${label}: the provision call must pin DOCKER_CONFIG to the caller's docker config dir — on a colima/Docker-Desktop host the CLI resolves its endpoint from ~/.docker, so a HOME-swapped 'docker info' falls back to the default socket and dies 'docker daemon unreachable' on a healthy daemon (the wizard had verified it seconds earlier)`);
    assert.ok(swapAt >= 0, `${label}: the HOME-swapping installer call is expected`);
    assert.ok(pinAt < swapAt, `${label}: the pin must be evaluated before the HOME-swapped call (while $HOME is still the caller's)`);
  }
});

test("the smoke seeds no loose extension — production LOOSE_EXTENSIONS is empty (#374), so the probe's anti-vacuous object is the repo-provisioned set", () => {
  const s = smoke();
  const installerAt = s.indexOf('bash "$INSTALLER"');
  assert.ok(installerAt > -1, "the installer call must exist");
  assert.ok(
    !s.slice(0, installerAt).includes(".pi/agent/extensions"),
    "the throwaway HOME must not seed any loose extension — the mirror list is empty in production (both entries became repo-owned, #374), so a host-side seed would prove nothing",
  );
  const grepAt = s.indexOf("extensions verified in image .*");
  const nextStepAt = s.indexOf('step "3/6');
  const echoAt = s.indexOf('step "    $EXT_LINE"');
  assert.ok(grepAt > installerAt, "the count line is lifted from provision.log after the installer runs — it is the probe's own in-image report");
  const caseAt = s.indexOf('*"4 repo-owned extensions + 0 loose items,"*)');
  assert.ok(caseAt > grepAt && caseAt < nextStepAt, "the count pin expects exactly the four repo-owned extensions (herdr fork, skill-tool, prompt-history.ts, subagent/) and no loose items — 4 is what the fresh fixture's installer checkout provisions, 0 pins the empty mirror list (#374)");
  assert.match(
    s.slice(grepAt, nextStepAt),
    /fail "the verified count is not '4 repo-owned extensions \+ 0 loose items'[\s\S]*vacuously/,
    "a divergent count is a named failure that keeps the vacuous-pass terminology — a dropped provisioned item must fail the smoke rather than pass visibly (#323's window, now over the repo-provisioned set)",
  );
  assert.ok(echoAt > grepAt && echoAt < nextStepAt, "the summary echoes the line into the step 2/6 output, before the next step");
});

test("the step 2/6 summary surfaces the in-image extension verified count from provision.log (#323) — provisioning success is not proof the probe counted the repo-provisioned set", () => {
  const s = smoke();
  const redirectAt = s.indexOf(">\"$PROVISION_LOG\"");
  const grepAt = s.indexOf("extensions verified in image .*");
  const echoAt = s.indexOf('step "    $EXT_LINE"');
  const nextStepAt = s.indexOf('step "3/6');
  assert.ok(redirectAt > -1, "step 2/6 redirects provisioning output into provision.log");
  assert.ok(grepAt > redirectAt, "the count line is lifted from provision.log after provisioning — it is the probe's own in-image report, emitted during the build battery");
  assert.match(
    s,
    /fail "provision\.log has no 'extensions verified in image/,
    "a missing count line is a named failure — the count line is the only direct signal that the probe counted the seeded item",
  );
  assert.match(
    s,
    /\*"4 repo-owned extensions \+ 0 loose items,"\*\) ;;/,
    "the surfaced count is pinned to the four repo-owned extensions (#374) with the mirror list empty — so a smaller count must fail the smoke rather than pass visibly (the vacuous-pass window: a provision helper dropped, presence-filter broken, wholesale COPY dropped)",
  );
  assert.ok(echoAt > grepAt && echoAt < nextStepAt, "the summary echoes the line into the step 2/6 output, before the next step");
  const pattern = s.match(/awk 'match\(\$0, \/([^/]*)\/\) \{ line = substr\(\$0, RSTART\) \} END \{ print line \}' "\$PROVISION_LOG"/)?.[1];
  assert.ok(pattern, "the extraction pattern is extractable from the smoke source");
  const work = mkdtempSync(join(tmpdir(), "e2esmoke-looseline-"));
  try {
    const log = join(work, "provision.log");
    writeFileSync(log, [
      "==> Ensuring npm package.json + devDependencies (/repo)…",
      "\x1b[32m==>\x1b[0m extensions verified in image (6 npm packages + 4 repo-owned extensions + 0 loose items, agent-owned; fd/rg/uv tools run).",
      "==> tailscale verified in image (binaries + pidfile-guarded single daemon).",
    ].join("\n") + "\n");
    const r = spawnSync("bash", ["-c", `awk 'match($0, /${pattern}/) { line = substr($0, RSTART) } END { print line }' "$LOG"`], {
      encoding: "utf8",
      env: { ...process.env, LOG: log },
    });
    assert.equal(r.status, 0, `the extraction exits 0 — a provision.log with no count line must not kill the script before the named failure below it; stderr: ${r.stderr}`);
    assert.equal(
      r.stdout.trim(),
      "extensions verified in image (6 npm packages + 4 repo-owned extensions + 0 loose items, agent-owned; fd/rg/uv tools run).",
      "the same extraction the smoke runs lifts the probe's report out of a provision.log shaped like the real one (ANSI-colored ==> prefix included) — the summary line is derived from the probe's report, not from the seed",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
