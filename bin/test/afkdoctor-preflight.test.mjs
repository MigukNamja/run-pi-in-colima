/**
 * The real launcher preflight family over the fully provisioned fixture: the
 * AFK and TUI launchers' --preflight OK lines, the retired Tailscale credential
 * gate gone (#1332), the probe refusal's byte-identity with a direct
 * launcher_preflight, the combines-with-nothing refusals, help staying help,
 * and the doctor wrap.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeAfkDoctorRepo, runDoctor, theLine } from "./afkdoctor-helpers.mjs";
import { CACHE, launchctlLists, plistFor } from "./afkdoctor-state.mjs";

function runLauncher(dir, launcher, args, extra = {}) {
  return spawnSync("bash", [join(dir, "bin", launcher), ...args], {
    encoding: "utf8",
    cwd: dir,
    timeout: extra.timeout ?? 30000,
    env: {
      HOME: join(dir, "home"),
      PATH: `${join(dir, "stub")}:${join(dir, "fbin")}`,
      DOCKER_LOG: join(dir, "docker-log.txt"),
      RPI_PROXY_STORE_DIR: join(dir, "home", ".sandcastle-secrets"),
      ...extra.env,
    },
  });
}

function firstError(r) {
  return r.stderr.split("\n").find((l) => l.includes("ERROR:")) ?? "";
}

function failMktempStub(dir) {
  const stub = join(dir, "stub", "mktemp");
  writeFileSync(
    stub,
    [
      "#!/usr/bin/env bash",
      'if [[ -n "${MKTEMP_FAIL_PATTERN:-}" && "${1:-}" == *"$MKTEMP_FAIL_PATTERN"* ]]; then exit 1; fi',
      'exec "$(dirname "$0")/../fbin/mktemp" "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(stub, 0o755);
}

test("the real AFK launcher's --preflight runs its own preflight, prints the OK line, and exits 0 before any side effect", () => {
  const dir = makeAfkDoctorRepo({ real: true });
  const hashFile = join(dir, ".sandcastle", ".image-build-hash-afk");
  const hashBefore = existsSync(hashFile) ? readFileSync(hashFile, "utf8") : null;
  const r = runLauncher(dir, "afk.sh", ["--preflight"]);
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.equal(r.stdout.trimEnd().split("\n").pop(), "AFK preflight: OK", "the last stdout line is the probe's OK line");
  const dockerCalls = readFileSync(join(dir, "docker-log.txt"), "utf8").trim().split("\n");
  for (const call of dockerCalls) {
    assert.equal(call, "info", `the probe touches docker only for info, got: ${call}`);
  }
  if (hashBefore === null) {
    assert.ok(!existsSync(hashFile), "no image hash file was created");
  } else {
    assert.equal(readFileSync(hashFile, "utf8"), hashBefore, "no image hash was touched");
  }
  assert.ok(!existsSync(join(dir, ".sandcastle", "afk.lock")), "no afklock was taken");
  assert.ok(!existsSync(join(dir, ".sandcastle", "logs")), "no run log was opened");
  assert.ok(!existsSync(join(dir, ".sandcastle", ".pi-state-afk")), "no pi-state was written");
  rmSync(dir, { recursive: true, force: true });
});

test("the real TUI launcher's --preflight adds the tailscale credential gate and prints its own OK line", () => {
  const dir = makeAfkDoctorRepo({ real: true });
  const r = runLauncher(dir, "tui.sh", ["--preflight"]);
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.equal(r.stdout.trimEnd().split("\n").pop(), "TUI preflight: OK", "the last stdout line is the probe's OK line");
  rmSync(dir, { recursive: true, force: true });
});

test("#1332: no launcher names a Tailscale credential — the TUI probe passes on GH_TOKEN-only forwards", () => {
  const dir = makeAfkDoctorRepo({ real: true });
  writeFileSync(join(dir, "home", ".sandcastle-secrets", "forwards.env"), "GH_TOKEN=github_pat_fixture\n");
  chmodSync(join(dir, "home", ".sandcastle-secrets", "forwards.env"), 0o600);
  const r = runLauncher(dir, "tui.sh", ["--preflight"]);
  assert.equal(r.status, 0, `the TUI probe must pass without any Tailscale credential: ${r.stderr}`);
  assert.ok(!r.stderr.includes("TAILSCALE_AUTHKEY") && !r.stdout.includes("TAILSCALE_AUTHKEY"), "the probe must not mention the retired Tailscale credential");
  assert.equal(r.stdout.trimEnd().split("\n").pop(), "TUI preflight: OK", "the last stdout line is the probe's OK line");
  const tui = readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "tui.sh"), "utf8");
  const afk = readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "afk.sh"), "utf8");
  assert.ok(!tui.includes("TAILSCALE_AUTHKEY"), "bin/tui.sh must not name the retired Tailscale credential");
  assert.ok(!afk.includes("TAILSCALE_AUTHKEY"), "bin/afk.sh must not name the retired Tailscale credential");
  rmSync(dir, { recursive: true, force: true });
});

test("the AFK probe's refusal is byte-identical to a direct launcher_preflight in the same fixture", () => {
  const dir = makeAfkDoctorRepo({ real: true });
  const drifted = join(dir, ".sandcastle", ".env");
  writeFileSync(drifted, "GH_TOKEN=\nZZPROBE_CANARY=dummy\n");
  chmodSync(drifted, 0o600);
  const viaLauncher = runLauncher(dir, "afk.sh", ["--preflight"]);
  const direct = spawnSync(
    "bash",
    ["-c", "source bin/lib/launcherlib.sh && launcher_preflight"],
    {
      encoding: "utf8",
      cwd: dir,
      env: {
        HOME: join(dir, "home"),
        PATH: `${join(dir, "stub")}:${join(dir, "fbin")}`,
        RPI_PROXY_STORE_DIR: join(dir, "home", ".sandcastle-secrets"),
      },
    },
  );
  assert.notEqual(viaLauncher.status, 0, "the drifted fixture must refuse");
  assert.notEqual(direct.status, 0, "the direct preflight must refuse too");
  assert.match(firstError(viaLauncher), /ZZPROBE_CANARY/);
  assert.equal(
    firstError(viaLauncher).replace(/\u001b\[[0-9;]*m/g, ""),
    firstError(direct).replace(/\u001b\[[0-9;]*m/g, ""),
    "the probe dies through the launcher's own preflight — same first ERROR line",
  );
  rmSync(dir, { recursive: true, force: true });
});

test("--preflight combines with nothing: --rebuild, positionals, and --attach each refuse with the contract line; --name refuses as retired", () => {
  const comboCases = [
    ["afk.sh", ["--preflight", "--rebuild"], /--rebuild belongs to a real launch\./],
    ["afk.sh", ["--preflight", "extra"], /--rebuild belongs to a real launch\./],
    ["afk.sh", ["--rebuild", "--preflight"], /--rebuild belongs to a real launch\./],
    ["tui.sh", ["--preflight", "--attach"], /--attach belongs to a real launch\./],
    ["tui.sh", ["--preflight", "extra"], /--attach belongs to a real launch\./],
  ];
  const nameCases = [
    ["afk.sh", ["--preflight", "--name", "w"]],
    ["afk.sh", ["--preflight", "--name=w"]],
    ["tui.sh", ["--preflight", "--name", "w"]],
    ["tui.sh", ["--preflight", "--name=w"]],
  ];
  for (const [launcher, args, needle] of comboCases) {
    const dir = makeAfkDoctorRepo({ real: true });
    const r = runLauncher(dir, launcher, args);
    const label = `${launcher} ${args.join(" ")}`;
    assert.notEqual(r.status, 0, `${label} must refuse`);
    assert.ok(!r.stdout.includes("preflight: OK"), `${label} must not print the OK line`);
    assert.match(
      r.stderr,
      /combines with nothing — re-run \.\/bin\/(afk|tui)\.sh --preflight alone/,
      `${label} names the probe's contract`,
    );
    assert.match(r.stderr, needle, `${label} names the tier's real-launch flag`);
    rmSync(dir, { recursive: true, force: true });
  }
  for (const [launcher, args] of nameCases) {
    const dir = makeAfkDoctorRepo({ real: true });
    const r = runLauncher(dir, launcher, args);
    const label = `${launcher} ${args.join(" ")}`;
    assert.notEqual(r.status, 0, `${label} must refuse`);
    assert.match(r.stderr, /--name is no longer supported — the sandbox has no tailnet node/, `${label} refuses with the retirement line`);
    assert.ok(!r.stdout.includes("preflight: OK"), `${label} must not print the OK line`);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2267: a probe setup failure fails closed — each mktemp refusal blocks with the failed setup and its repair named, the probe never runs, and no OK line or OK cache is produced", () => {
  for (const [pattern, which] of [["afk-doctor-out", "stdout"], ["afk-doctor-err", "stderr"]]) {
    const dir = makeAfkDoctorRepo({});
    assert.ok(existsSync(join(dir, "fbin", "mktemp")), "the fixture must link the real mktemp for the stub to delegate to");
    launchctlLists(dir, ["com.zeta.afk-queue"]);
    plistFor(dir, "com.zeta.afk-queue");
    failMktempStub(dir);
    const plog = join(dir, "probe-count.txt");
    const r = runDoctor(dir, ["check"], { env: { PROBE_LOG: plog, MKTEMP_FAIL_PATTERN: pattern } });
    assert.equal(r.status, 1, `${pattern}: must refuse with exit 1, got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    const line = theLine(r, pattern);
    assert.ok(line.startsWith("AFK QUEUE BLOCKED — "), `${pattern}: the verdict must be BLOCKED, got: ${line}`);
    assert.match(line, /mktemp/, `${pattern}: the verdict names the failed setup`);
    assert.match(line, new RegExp(which), `${pattern}: the verdict names which temp file failed`);
    assert.match(line, /bin\/afk-doctor\.sh check/, `${pattern}: the verdict names the repair`);
    assert.ok(!line.includes("AFK queue OK"), `${pattern}: no OK verdict, got: ${line}`);
    assert.ok(!existsSync(plog), `${pattern}: the probe must never run`);
    assert.ok(!existsSync(CACHE(dir)), `${pattern}: no OK cache may be written`);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("help stays help: --preflight --help and -h render the usage header, never the probe; tui --preflight --help refuses", () => {
  const dir = makeAfkDoctorRepo({ real: true });
  const r1 = runLauncher(dir, "afk.sh", ["--preflight", "--help"]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /afk\.sh — one command to kick off an AFK \(headless\) sandcastle run\./);
  assert.ok(!r1.stdout.includes("preflight: OK"));
  const r2 = runLauncher(dir, "afk.sh", ["-h"]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /--rebuild/);
  const r3 = runLauncher(dir, "tui.sh", ["--preflight", "--help"]);
  assert.notEqual(r3.status, 0, "the TUI launcher has no help arm — --help rides as a positional and the probe refuses");
  assert.match(r3.stderr, /combines with nothing/);
  assert.ok(!r3.stdout.includes("TUI preflight: OK"));
  rmSync(dir, { recursive: true, force: true });
});
