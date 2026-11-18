import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER, fixtureMap, tempRepo } from "../../../harness/lib/domainmapkit.mjs";

test("#560 a failing domain suite publishes its full log under .sandcastle/logs and names that durable path", () => {
  const map = fixtureMap();
  map.domains = map.domains.map((d) =>
    d.name === "host"
      ? { ...d, requires: [], suite: [{ command: "printf 'TAP version 13\\nnot ok 1 - boom\\n'; exit 1", tap: false, bite: false, rootGlobs: [] }] }
      : d,
  );
  const repo = tempRepo({ manifestText: JSON.stringify(map, null, 2) });
  repo.commit("vito/front-end/src/api/client.ts");
  const scratch = mkdtempSync(join(tmpdir(), "domainmap-log-"));
  const r = spawnSync(process.execPath, [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", join(scratch, "run.log")], {
    cwd: repo.dir,
    encoding: "utf8",
  });
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /FAIL host/);
  const shown = r.stdout.match(/^ {3}log {2}(\S+)$/m)?.[1];
  assert.ok(shown, `the failing log path must be printed, got:\n${r.stdout}`);
  assert.ok(shown.startsWith(join(repo.dir, ".sandcastle", "logs")), `the named log must outlive the ephemeral run log: ${shown}`);
  assert.ok(existsSync(shown), "the named file must exist after the run");
  assert.match(readFileSync(shown, "utf8"), /not ok 1 - boom/);
  rmSync(scratch, { recursive: true, force: true });
  rmSync(repo.dir, { recursive: true, force: true });
});

test("run mode executes every selected suite under --all — the deps step provisions declared requires before any suite runs", () => {
  const repo = tempRepo();
  try {
    repo.commit("vito/front-end/src/api/client.ts");
    const scopedLog = join(mkdtempSync(join(tmpdir(), "domainmap-log-")), "run.log");
    const scoped = spawnSync(process.execPath, [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--log", scopedLog], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(scoped.status, 0, `${scoped.stdout}\n${scoped.stderr}`);
    assert.match(scoped.stdout, /PASS vito\/front-end/);
    assert.doesNotMatch(scoped.stdout, /PASS host/, "an untouched domain's suite must not run");
    assert.match(scoped.stdout, /PASS contract/);
    const all = spawnSync(process.execPath, [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", scopedLog], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(all.status, 0, `${all.stdout}\n${all.stderr}`);
    assert.match(all.stdout, /PASS host/);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("#600: run mode refuses a stale served tree naming both hashes and runs the suite once the tree is served fresh", () => {
  const served = JSON.parse(JSON.stringify(fixtureMap()));
  const fe = served.domains.find((domain) => domain.name === "vito/front-end");
  fe.requires = [{ path: "vito/front-end/node_modules", hint: "echo no", servedBy: "FE_MARKER", servedLockfile: "vito/front-end/fe-lock.txt" }];
  const repo = tempRepo({ manifestText: JSON.stringify(served, null, 2) });
  try {
    const marker = join(repo.dir, "vito", "front-end", "fe-baked-marker");
    const manifestPath = join(repo.dir, "domains.json");
    writeFileSync(manifestPath, readFileSync(manifestPath, "utf8").replace("FE_MARKER", marker));
    const current = createHash("sha256").update("lock v1\n").digest("hex");
    repo.commit("vito/front-end/fe-lock.txt", "lock v1\n");
    const baked = createHash("sha256").update("older lock\n").digest("hex");
    writeFileSync(marker, `${baked}\n`);
    const runArgs = ["--root", repo.dir, "--base", "HEAD~1", "--log", join(mkdtempSync(join(tmpdir(), "domainmap-log-")), "run.log")];
    const stale = spawnSync(process.execPath, [RUNNER, "run", ...runArgs], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(stale.status, 1, `${stale.stdout}\n${stale.stderr}`);
    assert.match(stale.stdout, /FAIL vito\/front-end/);
    assert.match(stale.stdout, /the baked tree is stale/);
    assert.match(stale.stdout, new RegExp(baked), "the baked tree's lockfile hash must be named");
    assert.match(stale.stdout, new RegExp(current), "the current lockfile's hash must be named");
    writeFileSync(marker, `${current}\n`);
    const fresh = spawnSync(process.execPath, [RUNNER, "run", ...runArgs], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(fresh.status, 0, `${fresh.stdout}\n${fresh.stderr}`);
    assert.match(fresh.stdout, /PASS vito\/front-end/);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});
