// actionlint's expression lint (no binary in the suite — the same policy as

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SMOKE = join(ROOT, "test", "e2e", "smoke.sh");
const WIZARD = join(ROOT, "test", "e2e", "host-wizard.sh");
const REPROVISION = join(ROOT, "test", "e2e", "reprovision.sh");
const WORKFLOW = join(ROOT, ".github", "workflows", "e2e-smoke.yml");
const TEST_YML = join(ROOT, ".github", "workflows", "test.yml");

const smoke = () => readFileSync(SMOKE, "utf8");
const wizard = () => readFileSync(WIZARD, "utf8");
const reprovision = () => readFileSync(REPROVISION, "utf8");
const workflow = () => readFileSync(WORKFLOW, "utf8");

test("the smoke, wizard, and re-provision scenario exist, are executable, and parse as bash", () => {
  for (const f of [SMOKE, WIZARD, REPROVISION]) {
    assert.ok(statSync(f).mode & 0o111, `must be executable: ${f}`);
    const r = spawnSync("bash", ["-n", f], { encoding: "utf8" });
    assert.equal(r.status, 0, `bash -n must pass for ${f}: ${r.stderr}`);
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
  const grepAt = s.indexOf("grep -o 'extensions verified in image .*'");
  const nextStepAt = s.indexOf('step "3/6');
  const echoAt = s.indexOf('step "    $EXT_LINE"');
  assert.ok(grepAt > installerAt, "the count line is grepped from provision.log after the installer runs — it is the probe's own in-image report");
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
  const grepAt = s.indexOf("grep -o 'extensions verified in image .*'");
  const echoAt = s.indexOf('step "    $EXT_LINE"');
  const nextStepAt = s.indexOf('step "3/6');
  assert.ok(redirectAt > -1, "step 2/6 redirects provisioning output into provision.log");
  assert.ok(grepAt > redirectAt, "the count line is grepped from provision.log after provisioning — it is the probe's own in-image report, emitted during the build battery");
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
  const pattern = s.match(/grep -o '([^']*)' "\$PROVISION_LOG"/)?.[1];
  assert.ok(pattern, "the grep pattern is extractable from the smoke source");
  const work = mkdtempSync(join(tmpdir(), "e2esmoke-looseline-"));
  try {
    const log = join(work, "provision.log");
    writeFileSync(log, [
      "==> Ensuring npm package.json + devDependencies (/repo)…",
      "\x1b[32m==>\x1b[0m extensions verified in image (6 npm packages + 4 repo-owned extensions + 0 loose items, agent-owned; fd/rg/uv tools run).",
      "==> tailscale verified in image (binaries + pidfile-guarded single daemon).",
    ].join("\n") + "\n");
    const r = spawnSync("bash", ["-c", `grep -o '${pattern}' "$LOG" | tail -n 1`], {
      encoding: "utf8",
      env: { ...process.env, LOG: log },
    });
    assert.equal(r.status, 0, `the extraction pipeline exits 0; stderr: ${r.stderr}`);
    assert.equal(
      r.stdout.trim(),
      "extensions verified in image (6 npm packages + 4 repo-owned extensions + 0 loose items, agent-owned; fd/rg/uv tools run).",
      "the same pipeline the smoke runs lifts the probe's report out of a provision.log shaped like the real one (ANSI-colored ==> prefix included) — the summary line is derived from the probe's report, not from the seed",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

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
  assert.match(s, /diff -u "\$SNAP\//, "the first violation prints a diff naming the artifact");
  assert.ok(
    s.includes("models\\.json: unchanged — provider set still"),
    "the legacy branch of the re-provisioning report still expects the collapsed unchanged line",
  );
  assert.ok(
    s.includes("preserved — the credential-proxy store is live") && s.includes("proxy mode (ADR-0020): provider values live in the store"),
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
  assert.match(s, /credential\.helper.*= sandcastle/, "ADR-0012: helper configured in the AFK image");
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

test("the #334 step migrates the fixture and runs the proxy-mode preflight against a store in the throwaway WORK — store-only check, never a live daemon", () => {
  const s = smoke();
  assert.match(s, /step "3b\/6 proxy-mode matrix \(#334\/#357\)/, "the sweep has its own named step between the store-absent refusal and the entrypoint probes");
  assert.match(s, /RPI_PROXY_STORE_DIR="\$STORE"/, "the store lives in the smoke's throwaway WORK, never the real \/~/.sandcastle-secrets");
  assert.match(s, /cp "\$ROOT\/bin\/migrate-proxy-stage1\.sh" bin\/migrate-proxy-stage1\.sh \|\| exit 1/, "the fixture is installer-provisioned, not a clone — it lacks the tracked migration tool, so the smoke copies it in from the repo (a real checkout carries it; the copy anchors REPO_ROOT to the fixture, never the host repo)" );
  assert.match(s, /bash bin\/migrate-proxy-stage1\.sh \|\| exit 1/, "the migration is the sanctioned stage-1 path, run from the fixture");
  assert.ok(!/bash "\$ROOT"\/bin\/migrate-proxy-stage1\.sh/.test(s), "the repo copy must never be invoked in place from the fixture cwd — migrate-proxy-stage1.sh anchors REPO_ROOT to its own location and would migrate the host's real .sandcastle");
  assert.match(s, /source bin\/lib\/launcherlib\.sh \|\| exit 1/, "the preflight is the launcher's own — the smoke must not re-implement the gate");
  assert.match(s, /launcher_preflight \|\| exit 1/, "the bare no-argument preflight call (#357: the store providers.json derives the names) — the same call bin/tui.sh makes, now in proxy mode");
  assert.ok(!/node \.sandcastle\/proxylifecycle\.mjs (start|run)/.test(s), "the smoke never starts a live proxy daemon — preflight's check is store-only");
  const migrateAt = s.indexOf("migrate-proxy-stage1.sh");
  const entryAt = s.indexOf('step "4/6');
  assert.ok(migrateAt > -1 && entryAt > migrateAt, "the proxy-mode matrix runs before the entrypoint probes");
});

test("the #334 refusal probe re-adds an EMPTY provider line, requires the refusal to name it, and restores .env byte-identical before the 5/6 snapshot", () => {
  const s = smoke();
  assert.match(s, /printf 'GREENPT_API_KEY=\\n' >> \.sandcastle\/.env/, "the empty declaration — not a valued one — is the #334 ambient vector under test");
  assert.match(s, /if \( launcher_preflight \) >\/dev\/null 2>"\$WORK\/refusal\.err"; then/, "the preflight is invoked inside a ( ) subshell — envcheck's env_die refuses by exit 1, and an exit inside a bare if-condition kills the probe before it can branch (the 2nd smoke run's silent failure)");
  assert.match(s, /grep -q "GREENPT_API_KEY" "\$WORK\/refusal\.err"/, "the refusal names the offending key (count + names, never values)");
  assert.match(s, /grep -q '\^GREENPT_API_KEY=\$' \.sandcastle\/.env \|\| \{ printf 'ERROR: the refusal path edited \.env in place/, "the gate must refuse, never repair — the probe asserts .env untouched between refusal and undo");
  assert.match(s, /grep -v '\^GREENPT_API_KEY=\$' \.sandcastle\/.env > "\$WORK\/\.env\.undo"/, "the undo recomputes .env from its post-append state — a blind cp back from .env.clean would make the byte-compare tautological");
  assert.match(s, /cmp -s \.sandcastle\/.env "\$WORK\/.env\.clean"/, "the restore is byte-compared against the pre-append copy — the migration legitimately rewrote .env, so the pre-migrate snapshot is the wrong residue baseline");
  assert.ok(!/\.env\.premigrate/.test(s), "the pre-migrate .env snapshot is gone — it had zero consumers after the baseline fix and read as load-bearing");
  const refusalAt = s.indexOf("refusal.err");
  const reproAt = s.indexOf("reprovision.sh");
  assert.ok(refusalAt > -1 && reproAt > refusalAt, "the refusal probe restores .env before the re-provision scenario snapshots it");
});

test("the #343 forwards probe poisons forwards.env with a provider key, requires both layers to hold, and restores byte-identical", () => {
  const s = smoke();
  assert.match(s, /printf 'GREENPT_API_KEY=e2e-poison-DO-NOT-SHIP\\n' >> "\$WORK\/store\/forwards\.env"/, "the poison is a VALUED provider line in the forward list — the #343 vector under test");
  assert.match(s, /if \( launcher_preflight \) >\/dev\/null 2>"\$WORK\/fwd-refusal\.err"; then/, "the preflight refusal is invoked in a ( ) subshell, same shape as the #334 probe");
  assert.match(s, /grep -q "GREENPT_API_KEY" "\$WORK\/fwd-refusal\.err"/, "the refusal names the offending key (never the value)");
  assert.match(s, /grep -q 'forwards\.env' "\$WORK\/fwd-refusal\.err"/, "the refusal names the offending file");
  assert.match(s, /FIXTURE_FORWARDS="\$FIXTURE\/.sandcastle\/forwards\.mjs"/, "the choke-point probe imports the provisioned forwards.mjs — the artifact both runners ship, not a re-implementation");
  assert.match(s, /\[\[ "\$FWD_KEYS" == "GH_TOKEN" \]\]/, "the forward map from a poisoned store is exactly the allowlisted GH_TOKEN — the provider key is dropped, not shipped");
  assert.match(s, /cmp -s "\$WORK\/store\/forwards\.env" "\$WORK\/forwards\.clean"/, "the poison is undone byte-identical before the 5/6 re-provision consumes the store");
});

test("the #347 supply probe seeds a name-only line supplied off the forwardable vocabulary, requires the remedy to name FORWARDABLE_NAMES with the positive control, and restores byte-identical", () => {
  const s = smoke();
  assert.match(s, /printf 'ZZPROBE_CANARY=\\n' >> \.sandcastle\/\.env/, "the vector is a NAME-ONLY line in .env — no value ever enters the manifest");
  assert.match(s, /printf 'ZZPROBE_CANARY=e2e-poison-DO-NOT-SHIP\\n' >> "\$WORK\/store\/forwards\.env"/, "the supply is off the forwardable vocabulary — the #347 pass-then-discard vector");
  assert.match(s, /if \( launcher_preflight \) >\/dev\/null 2>"\$WORK\/fwd-vocab-refusal\.err"; then/, "the refusal runs in a ( ) subshell, same shape as the #334/#343 probes");
  assert.match(s, /grep -q "ZZPROBE_CANARY" "\$WORK\/fwd-vocab-refusal\.err"/, "the refusal names the offending name (never the value)");
  assert.match(s, /grep -q "FORWARDABLE_NAMES" "\$WORK\/fwd-vocab-refusal\.err"/, "the refusal names the deliberate-vocabulary remedy");
  assert.match(s, /grep -q "GH_TOKEN" "\$WORK\/fwd-vocab-refusal\.err"/, "the refusal lists the current vocabulary — the positive control proving GH_TOKEN itself stays forwardable");
  assert.match(s, /cmp -s \.sandcastle\/\.env "\$WORK\/\.env\.clean"/, "the canary is undone byte-identical before the 5/6 re-provision consumes the manifest");
  assert.match(s, /cmp -s "\$WORK\/store\/forwards\.env" "\$WORK\/forwards\.clean"/, "forwards.env restored byte-identical after the probe");
  const probeAt = s.indexOf("ZZPROBE_CANARY=");
  const reproAt = s.indexOf("re-provision scenario");
  assert.ok(probeAt > -1 && reproAt > probeAt, "the #347 probe runs before the 5/6 re-provision — its byte-identical restores are what keep that scenario's snapshot clean");
});

test("the re-provision scenario drops the create-once canary before its launcher preflight — the #347 names-only gate would otherwise refuse the valued canary line", () => {
  const s = reprovision();
  const canaryAt = s.indexOf('printf \'%s=%s\\n\' "$CANARY_KEY" "$CANARY_VALUE" >> "$ENVF"');
  const dropAt = s.indexOf('grep -v "^${CANARY_KEY}=" "$ENVF"');
  const preflightAt = s.indexOf("launcher_preflight || exit 1");
  assert.ok(canaryAt > -1, "the canary injection is expected (write-once proof)");
  assert.ok(dropAt > canaryAt, "the canary drop must come after the injection");
  assert.ok(preflightAt > dropAt, "the launcher preflight runs on the canary-free .env — a valued non-provider line would refuse (#347)");
  assert.match(s, /mv "\$ENVF\.namesonly" "\$ENVF"/, "the drop rewrites .env through a temp file under umask 077 — the 0600 contract survives");
});

test("the #343 forwards probe restores forwards.env before verifying the restore \u2014 the cmp must follow the cp", () => {
  const s = smoke();
  const block = s.slice(s.indexOf('step "    refusal probe:'), s.indexOf('step "    forwards probe:'));
  assert.ok(block.length > 0, "the #343 block is bounded by its refusal-probe and forwards-probe step lines");
  const restore = block.indexOf('cp "$WORK/forwards.clean" "$WORK/store/forwards.env"');
  const verify = block.indexOf('cmp -s "$WORK/store/forwards.env" "$WORK/forwards.clean"');
  assert.ok(restore !== -1 && verify !== -1, "both the restore cp and the verify cmp exist in the #343 block");
  assert.ok(restore < verify, "the restore runs BEFORE the verify cmp \u2014 cmp-before-restore compares the file the probe just poisoned against its own pre-poison snapshot and can never pass (latent since #343; caught by the 2026-11-05 owner e2e run)");
});

test("the #334 ambient-net probe runs the REAL baked pi-work with a stubbed pi binary, requires a positive control, and asserts the provider sentinel absent", () => {
  const s = smoke();
  assert.match(s, /mktemp -d "\$\{RPI_E2E_WORK_DIR:-\$HOME\}\/e2e-smoke\.XXXXXX"/, "the smoke's temp tree lives under the user home \u2014 colima bind-mounts only its configured paths (default: the home dir), so a macOS TMPDIR fixture would present an EMPTY workspace to the daemon and the first bind-mounted run would fail with pi-work's no-.env error");
  assert.match(s, /\[\[ -f "\$FIXTURE\/.sandcastle\/.env" \]\] \|\| fail "#334 ambient-net probe: the fixture lost \.sandcastle\/\.env before the probe/, "a host-side pre-check confirms the fixture still has .env before the guard runs \u2014 so a guard failure is unambiguously a daemon-sharing problem, never misreported when the fixture itself regressed");
  assert.match(s, /docker run --rm --entrypoint sh --user "\$UID_GID" -v "\$FIXTURE:\/home\/agent\/workspace" "\$IMG_TUI_334" -c 'test -f \/home\/agent\/workspace\/.sandcastle\/.env'/, "the first bind-mounted run is preceded by a daemon-visibility guard \u2014 an invisible fixture path must fail with the RPI_E2E_WORK_DIR remedy, not pi-work's generic no-.env error");
  assert.match(s, /RPI_E2E_WORK_DIR=\$RPI_E2E_WORK_DIR is not an existing, writable directory/, "a bad RPI_E2E_WORK_DIR override fails fast with the named remedy \u2014 raw mktemp output must not surface as a confusing code bug");
  assert.match(s, /"\$WORK" == \*\/e2e-smoke\.\* \]\]; then/, "the cleanup rm -rf fires only on the smoke's own path shape \u2014 with WORK now under the user home, a future edit that leaves WORK unset or repointed must never turn the trap into a home-directory deletion");
  assert.match(s, /--entrypoint \/usr\/local\/bin\/pi-work/, "the probe exercises the image-baked pi-work, not a re-rendered copy");
  assert.match(s, /-e TMUX=probe/, "TMUX set takes pi-work's exec-pi shortcut — the stubbed binary answers instead of a TUI");
  assert.match(s, /-e PATH=\/tmp\/fakebin:/, "the stub shadows pi via PATH, never by overwriting the baked binary");
  assert.match(s, /-e GREENPT_API_KEY=ambient-sentinel -e AMBIENTPROBE_SENTINEL=here/, "ambient exports seed both the vector and its positive control");
  assert.match(s, /-v "\$FIXTURE:\/home\/agent\/workspace"/, "the fixture mounts as the workspace — the post-migrate proxy-shaped models.json drives the conditional unset");
  assert.match(s, /-v "\$WORK\/probe\.env:\/home\/agent\/workspace\/\.sandcastle\/.env:ro"/, "the probe .env overlays the real one — the refusal-probe-restored file is never mutated");
  assert.match(s, /grep -q '\^AMBIENTPROBE_SENTINEL=here\$' "\$WORK\/ambient\.out"/, "the control must be present first — without it the probe is vacuous");
  assert.match(s, /if grep -q 'ambient-sentinel' "\$WORK\/ambient\.out"; then/, "the provider sentinel's absence is asserted as a negation, after the control passes");
  assert.match(s, /resolveEnv approximation/, "the posture is stated in the run log: the probe hand-builds the runner's -e injection because resolveEnv is unexported");
  const RENDER = resolve(import.meta.dirname, "..", "bin", "lib", "render.sh");
  const IMAGEBUILD = resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh");
  const HELPER_TPL = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "ghfetch.sh.tpl");
  const SENTENCES = resolve(import.meta.dirname, "..", "bin", "lib", "sentences.sh");
  const dir = mkdtempSync(join(tmpdir(), "ambient-unset-"));
  try {
    const dst = join(dir, "rendered");
    const r = spawnSync("bash", ["-c",
      `source ${JSON.stringify(RENDER)} && source ${JSON.stringify(SENTENCES)} && source ${JSON.stringify(IMAGEBUILD)} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))} && render_template ${JSON.stringify(dst)} ${JSON.stringify(join(ROOT, "bin", "lib", "tpl", "Dockerfile.tpl"))} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "gitleaks.tpl"))})" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(HELPER_TPL)})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "piwork.sh.tpl"))})"  "$@" "\${SENTENCE_ARGS[@]}"  $(seam_dockerfile_render_values)`,
      "render_template",
      'NPM_EXTENSIONS="synthetic-pkg@1.0.0" ',
      "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9",
      "PROVIDER_KEY_NAMES=GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY",
    ], { encoding: "utf8" });
    assert.equal(r.status, 0, `Dockerfile render failed: ${r.stderr}`);
    assert.match(readFileSync(dst, "utf8"), /unset GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/, "the rendered Dockerfile bakes the four-state unset against the ACTUAL key names \u2014 the template's __PROVIDER_KEY_NAMES__ placeholder is substituted at render time, so the baked pi-work drops the ambient export the probe seeds");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the ambient-unset cross-pin's key list is the PRODUCTION derivation — pk_parse over the installable fixture, not a literal (#340)", () => {
  const RENDER = resolve(import.meta.dirname, "..", "bin", "lib", "render.sh");
  const IMAGEBUILD = resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh");
  const HELPER_TPL = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "ghfetch.sh.tpl");
  const SENTENCES = resolve(import.meta.dirname, "..", "bin", "lib", "sentences.sh");
  const PROVIDERKEYS = resolve(import.meta.dirname, "..", "bin", "lib", "providerkeys.sh");
  const MODELS_SRC = resolve(import.meta.dirname, "..", "test", "fixtures", "models.json");
  const dir = mkdtempSync(join(tmpdir(), "ambient-unset-derived-"));
  try {
    const dst = join(dir, "rendered");
    const r = spawnSync("bash", ["-c",
      `set -euo pipefail
source ${JSON.stringify(RENDER)} || exit 2
source ${JSON.stringify(SENTENCES)} || exit 2
source ${JSON.stringify(IMAGEBUILD)} || exit 2
source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))} || exit 2
source ${JSON.stringify(PROVIDERKEYS)} || exit 2
pk_parse ${JSON.stringify(MODELS_SRC)} || exit 3
[[ -z "$PK_REFUSAL_TEXT" ]] || { printf '%s\\n' "$PK_REFUSAL_TEXT" >&2; exit 4; }
[[ -n "$PK_REQUIRED_LIST" ]] || { echo "pk_parse derived an EMPTY PK_REQUIRED_LIST from the installable fixture" >&2; exit 5; }
printf 'KEYS=%s\\n' "$PK_REQUIRED_LIST"
render_template ${JSON.stringify(dst)} ${JSON.stringify(join(ROOT, "bin", "lib", "tpl", "Dockerfile.tpl"))} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "gitleaks.tpl"))})" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(HELPER_TPL)})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "tpl", "piwork.sh.tpl"))})" "$@" "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" \${SENTENCE_ARGS[@]+"\${SENTENCE_ARGS[@]}"} $(seam_dockerfile_render_values)`,
      "render_template",
      'NPM_EXTENSIONS="synthetic-pkg@1.0.0" ',
      "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9",
    ], { encoding: "utf8" });
    assert.equal(r.status, 0, `derived Dockerfile render failed: ${r.stderr}`);
    const keys = /^KEYS=(.*)$/m.exec(r.stdout)?.[1];
    assert.equal(keys, "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY", "pk_parse over the installable fixture (the same models source the #348 guard derives from) must produce exactly the vector the cross-pin and the ambient probe pin — a rename, reorder or source-change in the production key derivation fails HERE, loudly, instead of drifting the baked unset behind a green literal");
    assert.match(readFileSync(dst, "utf8"), new RegExp(`unset ${keys}`), "the rendered Dockerfile bakes the four-state unset against the list the PRODUCTION derivation produced — pk_parse (bin/lib/providerkeys.sh) is where PK_REQUIRED_LIST comes from (phase_key_gate sets it, bin/lib/interactiveslice.sh renders it), so template+renderer are proven against the real derivation, not a hand-copied literal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the shipped interactive-slice render derives PROVIDER_KEY_NAMES from PK_REQUIRED_LIST — the invocation the cross-pin must mirror (#340)", () => {
  const s = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "interactiveslicelib", "renderdocker.sh"), "utf8");
  const callAt = s.indexOf('render_template "$DF" "$SCRIPT_DIR/lib/tpl/Dockerfile.tpl"');
  assert.ok(callAt > -1, "the interactive slice renders .sandcastle/Dockerfile from Dockerfile.tpl");
  const block = s.slice(callAt, s.indexOf("|| die", callAt));
  assert.ok(block.length > 0, "the shipped render call is extractable up to its die guard");
  assert.match(
    block,
    /"PROVIDER_KEY_NAMES=\$\{PK_REQUIRED_LIST:-\}"/,
    "the shipped render must pass the pk_parse-derived PK_REQUIRED_LIST as PROVIDER_KEY_NAMES — the ambient-unset cross-pin exercises only template+renderer, so if this invocation ever stops consuming PK_REQUIRED_LIST (renamed var, different source, hard-coded list) the baked pi-work would unset the wrong names while every pin stays green (#340)",
  );
});

test("the #334 handoff reuses the runtime-generated token for forwards.env — no new key material", () => {
  const s = smoke();
  assert.match(s, /printf 'GH_TOKEN=%s\\n' "\$E2E_TOKEN" > "\$STORE\/forwards\.env"/, "the forwards handoff carries the smoke's own generated hex, never a literal");
  assert.match(s, /chmod 600 "\$STORE\/forwards\.env"/, "the forwards file meets the 0600 contract env_require_forward enforces");
});

test("the #334 refusal probe's control flow survives the exit-based refusal — executed, not grep-pinned", () => {
  const s = smoke();
  const cpMark = 'cp .sandcastle/.env "$WORK/.env.clean"';
  const closerMark = ') || fail "#334 refusal probe failed';
  const cpAt = s.indexOf(cpMark);
  const closerAt = s.indexOf(closerMark);
  assert.ok(cpAt > -1 && closerAt > cpAt, "the probe block is extractable between its .env.clean capture and its fail line");
  const srcAt = s.lastIndexOf('source bin/lib/launcherlib.sh || exit 1', cpAt);
  assert.ok(srcAt > -1, "the probe sources the launcher's own preflight before probing it");
  const block = s.slice(srcAt, closerAt);
  const refusalDie = 'launcher_preflight() { env_die "credential-proxy gate: 1 provider key line(s) for [GREENPT_API_KEY] in .sandcastle/.env — in proxy mode the runner must never see these names"; }';
  const run = (stub) => {
    const dir = mkdtempSync(join(tmpdir(), "refusal-probe-"));
    try {
      mkdirSync(join(dir, "bin/lib"), { recursive: true });
      mkdirSync(join(dir, ".sandcastle"), { recursive: true });
      copyFileSync(join(ROOT, "bin", "lib", "envcheck.sh"), join(dir, "bin", "lib", "envcheck.sh"));
      cpSync(join(ROOT, "bin", "lib", "envchecklib"), join(dir, "bin", "lib", "envchecklib"), { recursive: true });
      writeFileSync(join(dir, "bin", "lib", "launcherlib.sh"), `source "$(dirname "\${BASH_SOURCE[0]}")/envcheck.sh"\n${stub}\n`);
      writeFileSync(join(dir, ".sandcastle", ".env"), "GH_TOKEN=e2e-hex\n");
      chmodSync(join(dir, ".sandcastle", ".env"), 0o600);
      const harness = `fail() { printf 'ERROR: %s\\n' "$*" >&2; exit 1; }\n${block}\nexit $?`;
      const r = spawnSync("bash", ["-c", harness], { env: { ...process.env, WORK: dir, FIXTURE: dir }, cwd: dir, encoding: "utf8" });
      return {
        status: r.status,
        stderr: r.stderr,
        refusalErr: readFileSync(join(dir, "refusal.err"), "utf8"),
        envAfter: readFileSync(join(dir, ".sandcastle", ".env"), "utf8"),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const refused = run(refusalDie);
  assert.equal(refused.status, 0, `the probe must survive the refusal (env_die exits; the ( ) wrap contains it) and reach the restore+cmp assertions — stderr: ${refused.stderr}`);
  assert.match(refused.refusalErr, /GREENPT_API_KEY/, "the refusal names the offending key (count + names, never values)");
  assert.ok(!refused.refusalErr.includes("e2e-hex"), "the refusal names the key, never its value — the same contract the failure dump tails into the human's terminal");
  assert.equal(refused.envAfter, "GH_TOKEN=e2e-hex\n", "the probe's empty-line edit is restored byte-identical against the .env.clean baseline");
  const notRefused = run("launcher_preflight() { return 0; }");
  assert.equal(notRefused.status, 1, "a preflight that fails to refuse must fail the probe");
  assert.match(notRefused.stderr, /did not refuse/, "the did-not-refuse branch names the open ambient channel loudly");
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
  assert.match(w, /! -t 0/, "the non-interactive branch exists");
  const nb = w.slice(w.indexOf("if [[ ! -t 0 ]]"), w.indexOf("ask() {"));
  assert.match(nb, /exit 0/, "the runbook branch is informational (exit 0)");
});

test("the workflow keeps the manual trigger plus a nightly schedule and never leaks into the offline contract", () => {
  const w = workflow();
  const t = readFileSync(TEST_YML, "utf8");
  assert.match(w, /^on:\n  workflow_dispatch:\n/m, "manual trigger present");
  assert.match(w, /^  schedule:\n    - cron: "17 3 \* \* \*"$/m, "nightly cron present — the real-docker smoke runs unattended (reverses the #195 dispatch-only choice)");
  assert.ok(!/pull_request/.test(w), "no pull_request trigger — a new file must not re-shape CI");
  assert.ok(!/^  push:/m.test(w), "no push trigger");
  assert.ok(!/secrets\./.test(w), "no secrets consumed — the smoke generates its own key material");
  assert.match(w, /permissions:\n  contents: read\n/, "read-only permissions");
  assert.match(w, /bash test\/e2e\/smoke\.sh/, "the job runs the smoke");
  assert.match(w, /timeout-minutes: 45/, "image builds get a generous but bounded timeout");
  const pin = t.match(/actions\/checkout@([0-9a-f]+)/)?.[1];
  assert.ok(pin, "test.yml's checkout pin is discoverable");
  assert.ok(w.includes(`actions/checkout@${pin}`), "the same pinned checkout sha as test.yml");
  assert.ok(!t.includes("e2e"), "test.yml stays byte-for-byte the offline contract — no e2e references");
});

test("isolation: the npm-test glob cannot pick up the e2e tree, and no .test.mjs lives there", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(
    pkg.scripts.test,
    'node scripts/test-parallel.mjs "test/*.test.mjs" "credential-proxy/test/*.test.mjs" "afk-run/test/*.test.mjs" "herdr/test/*.test.mjs" "tui-run/test/*.test.mjs" "vmguard/test/*.test.mjs" "comment-gate/test/*.test.mjs" "vito/orchestrator/test/*.test.mjs" "vito/back-end/test/*.test.mjs"',
    "explicit globs only (the parallel runner shards them into two node --test processes) — the e2e tree stays unswept (this file is the e2e tree's offline sentinel) and each service folder (ADR-0024) joins by name, as does the host-only gate folder (#422)",
  );
  const e2e = readdirSync(join(ROOT, "test", "e2e"));
  assert.ok(!e2e.some((f) => f.endsWith(".test.mjs")), `no offline-suite tests inside test/e2e (found: ${e2e})`);
  assert.ok(
    e2e.includes("smoke.sh") && e2e.includes("host-wizard.sh") && e2e.includes("reprovision.sh"),
    "the smoke + wizard + re-provision scenario ship together",
  );
});

test("the docker-absent skip path is real: scrubbed PATH → named reason, exit 0 — on every host", () => {
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-nodocker-"));
  try {
    const r = spawnSync("/bin/bash", [SMOKE], {
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: empty, HOME: tmpdir() },
    });
    assert.equal(r.status, 0, `the skip path must exit 0; stderr: ${r.stderr}`);
    assert.match(r.stdout ?? "", /skip: docker unavailable \(CLI or daemon\)/, "the named reason, rendered");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the gate's docker-absent path is a named failure: scrubbed PATH + RPI_E2E=1 → exit 1, never a skip (#543)", () => {
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-gate-nodocker-"));
  try {
    const r = spawnSync("/bin/bash", [SMOKE], {
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: empty, HOME: tmpdir(), RPI_E2E: "1" },
    });
    assert.equal(r.status, 1, `the gate path must fail, not skip; stderr: ${r.stderr}`);
    assert.match(r.stderr ?? "", /docker unavailable \(CLI or daemon\)/, "the named cause");
    assert.match(r.stderr ?? "", /did-not-run outcome is a failure, never a skip/, "the rule the refusal enforces");
    assert.ok(!(r.stdout ?? "").includes("skip:"), "no skip line rides the gate path — a skip there would read as a pass");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the re-provision scenario's docker-absent path: chain env present + scrubbed PATH → named skip, exit 0", () => {
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-repro-nodocker-"));
  try {
    const r = spawnSync("/bin/bash", [REPROVISION], {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        PATH: empty,
        HOME: tmpdir(),
        E2E_FIXTURE: empty,
        E2E_HOME: empty,
        E2E_PROXY_STORE_DIR: empty,
        E2E_IMG_TUI: "sandcastle:e2e",
        E2E_IMG_AFK: "sandcastle:e2e-afk",
      },
    });
    assert.equal(r.status, 0, `the scenario's skip path must exit 0; stderr: ${r.stderr}`);
    assert.match(r.stdout ?? "", /skip: docker unavailable/, "the named skip, rendered (the #191 pattern)");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the re-provision scenario without the chain env is a named failure, exit 1 — never a skip", () => {
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-repro-noenv-"));
  try {
    const r = spawnSync("/bin/bash", [REPROVISION], {
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: empty, HOME: tmpdir() },
    });
    assert.equal(r.status, 1, `a missing chain variable is a failure, exit 1; stderr: ${r.stderr}`);
    assert.match(r.stderr ?? "", /E2E_FIXTURE is empty/, "the missing variable, named");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the pin mechanism: docker resolution under a throwaway HOME dies unpinned and is rescued by the caller's config dir", () => {
  const work = mkdtempSync(join(tmpdir(), "e2esmoke-dockercfg-"));
  try {
    const realHome = join(work, "realhome");
    const throwaway = join(work, "throwaway");
    mkdirSync(join(realHome, ".docker", "contexts"), { recursive: true });
    mkdirSync(throwaway, { recursive: true });
    writeFileSync(join(realHome, ".docker", "config.json"), JSON.stringify({ currentContext: "colima" }));
    const bin = join(work, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "docker"),
      [
        "#!/usr/bin/env bash",
        'cfg="${DOCKER_CONFIG:-$HOME/.docker}"',
        '[ -f "$cfg/config.json" ] && grep -q currentContext "$cfg/config.json" 2>/dev/null || exit 1',
        '[ "$1" = info ] && exit 0',
        "exit 42",
      ].join("\n"),
    );
    chmodSync(join(bin, "docker"), 0o755);
    const env = (extra) => ({ PATH: `${bin}:/usr/bin:/bin`, ...extra });
    const unpinned = spawnSync("docker", ["info"], {
      env: env({ HOME: throwaway }),
      encoding: "utf8",
    });
    assert.ok(unpinned.status !== 0, "unpinned: the throwaway HOME hides the context store — docker info fails on a healthy daemon (the reported bug's mechanism)");
    const pinned = spawnSync(
      "/bin/bash",
      ["-c", 'pin="${DOCKER_CONFIG:-$HOME/.docker}"; DOCKER_CONFIG="$pin" HOME="$tw" docker info', "e2esmoke-dockercfg"],
      {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: realHome, tw: throwaway },
        encoding: "utf8",
      },
    );
    assert.equal(pinned.status, 0, `the caller's config dir, computed before the swap and handed through, resolves the context; stderr: ${pinned.stderr}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
