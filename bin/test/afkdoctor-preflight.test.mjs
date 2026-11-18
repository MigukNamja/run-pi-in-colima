/**
 * The real launcher preflight family over the fully provisioned fixture: the
 * AFK and TUI launchers' --preflight OK lines, the tailscale credential gate,
 * the probe refusal's byte-identity with a direct launcher_preflight, the
 * combines-with-nothing refusals, help staying help, and the doctor wrap.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureRepo } from "./afkdoctor-helpers.mjs";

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

test("the real AFK launcher's --preflight runs its own preflight, prints the OK line, and exits 0 before any side effect", () => {
  const dir = fixtureRepo({ real: true });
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
  const dir = fixtureRepo({ real: true });
  const r = runLauncher(dir, "tui.sh", ["--preflight"]);
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.equal(r.stdout.trimEnd().split("\n").pop(), "TUI preflight: OK", "the last stdout line is the probe's OK line");
  rmSync(dir, { recursive: true, force: true });
});

test("the TUI probe refuses when the tailscale credential is missing from the store forwards", () => {
  const dir = fixtureRepo({ real: true });
  writeFileSync(join(dir, "home", ".sandcastle-secrets", "forwards.env"), "GH_TOKEN=github_pat_fixture\n");
  chmodSync(join(dir, "home", ".sandcastle-secrets", "forwards.env"), 0o600);
  const r = runLauncher(dir, "tui.sh", ["--preflight"]);
  assert.notEqual(r.status, 0, "the TUI probe must fail without TAILSCALE_AUTHKEY");
  assert.match(firstError(r), /TAILSCALE_AUTHKEY/);
  assert.ok(!r.stdout.includes("TUI preflight: OK"), "no OK line is printed on refusal");
  rmSync(dir, { recursive: true, force: true });
});

test("the AFK probe's refusal is byte-identical to a direct launcher_preflight in the same fixture", () => {
  const dir = fixtureRepo({ real: true });
  const drifted = join(dir, ".sandcastle", ".env");
  writeFileSync(drifted, "GH_TOKEN=\nZZPROBE_CANARY=dummy\n");
  chmodSync(drifted, 0o600);
  const viaLauncher = runLauncher(dir, "afk.sh", ["--preflight"]);
  const direct = spawnSync(
    "bash",
    ["-c", 'source bin/lib/launcherlib.sh && FORWARD_EXCLUDE="TAILSCALE_AUTHKEY" && launcher_preflight GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY'],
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

test("--preflight combines with nothing: --rebuild, --name, positionals, and --attach each refuse with the contract line", () => {
  const refusesCombo = (launcher, args) => {
    const dir = fixtureRepo({ real: true });
    const r = runLauncher(dir, launcher, args);
    const label = `${launcher} ${args.join(" ")}`;
    assert.notEqual(r.status, 0, `${label} must refuse`);
    assert.ok(!r.stdout.includes("preflight: OK"), `${label} must not print the OK line`);
    assert.match(
      r.stderr,
      /combines with nothing — re-run \.\/bin\/(afk|tui)\.sh --preflight alone; --(name|attach) and --(rebuild|attach) belong to a real launch\./,
      `${label} names the probe's contract`,
    );
    rmSync(dir, { recursive: true, force: true });
  };
  refusesCombo("afk.sh", ["--preflight", "--rebuild"]);
  refusesCombo("afk.sh", ["--preflight", "--name", "w"]);
  refusesCombo("afk.sh", ["--preflight", "extra"]);
  refusesCombo("afk.sh", ["--rebuild", "--preflight"]);
  refusesCombo("afk.sh", ["--preflight", "--name=w"]);
  refusesCombo("tui.sh", ["--preflight", "--attach"]);
  refusesCombo("tui.sh", ["--preflight", "extra"]);
});

test("help stays help: --preflight --help and -h render the usage header, never the probe; tui --preflight --help refuses", () => {
  const dir = fixtureRepo({ real: true });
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
