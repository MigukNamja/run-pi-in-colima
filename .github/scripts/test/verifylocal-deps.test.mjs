/**
 * Seam: .github/scripts/test/verifylocal-deps.test.mjs — the deps step's provisioning: an absent
 * requires path runs its hint once and passes, a present path never re-runs it, and a
 * servedBy path is judged by the image tree's lockfile hash, a stale tree refusing with
 * both hashes and never provisioning in place (#573, #600).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { run, withTempRepo } from "./verifylocal-helpers.mjs";

test("#573: the deps step provisions an absent requires path by running its hint, then passes once the path exists", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "mkdir -p vendor/tool/node_modules" }],
          },
        ],
      }),
    );
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "declare a dependency"]);
    assert.ok(!existsSync(join(dir, "vendor")), "the fixture starts unprovisioned");
    const r = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, `the hint must provision the declared path, got:\n${r.out}`);
    assert.match(r.stdout, /provisioning vendor\/tool\/node_modules — mkdir -p vendor\/tool\/node_modules/);
    assert.match(r.stdout, /PASS deps/);
    assert.ok(existsSync(join(dir, "vendor", "tool", "node_modules")), "the hint must have run in the repo root");
    const again = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(again.status, 0, again.out);
    assert.doesNotMatch(again.stdout, /provisioning/, "a present path never re-runs its hint");
  });
});

test("#573: a present requires path never runs its hint, and two domains sharing a hint provision once", () => {
  withTempRepo((dir, g, script) => {
    const hint = `printf 'ran\\n' >> ${JSON.stringify(join(dir, "marks.txt"))} && mkdir -p vendor/one/node_modules`; 
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          { name: "one", paths: ["app.mjs"], suite: [], contracts: [], requires: [{ path: "vendor/one/node_modules", hint }] },
          { name: "two", paths: ["app.mjs"], suite: [], contracts: [], requires: [{ path: "vendor/two/node_modules", hint }] },
        ],
      }),
    );
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "declare a shared dependency"]);
    const r = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(readFileSync(join(dir, "marks.txt"), "utf8").trim().split("\n"), ["ran"], "the duplicated hint ran once — provisioning is defined exactly once");
    assert.doesNotMatch(r.stdout, /PASS (one|two)/, "the deps step is the orchestrator's, not the domains runner's");
  });
});

test("#600: a requires path served by the image tree passes the deps step without provisioning", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(join(dir, "lock.txt"), "lock payload\n");
    const marker = join(dir, "served-marker");
    const served = createHash("sha256").update("lock payload\n").digest("hex");
    writeFileSync(marker, `${served}\n`);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "mkdir -p vendor/tool/node_modules", servedBy: marker, servedLockfile: "lock.txt" }],
          },
        ],
      }),
    );
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "declare a served dependency"]);
    const r = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /served by/);
    assert.doesNotMatch(r.stdout, /provisioning vendor\/tool\/node_modules/, "a served path must never be provisioned into the shared tree");
    assert.ok(!existsSync(join(dir, "vendor")), "the hint must not have run");
  });
});

test("#600: a stale served tree refuses the deps step naming both hashes and never provisions", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(join(dir, "lock.txt"), "lock payload\n");
    const marker = join(dir, "served-marker");
    const baked = createHash("sha256").update("older lock payload\n").digest("hex");
    const current = createHash("sha256").update("lock payload\n").digest("hex");
    writeFileSync(marker, `${baked}\n`);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [],
            contracts: [],
            requires: [{ path: "vendor/tool/node_modules", hint: "mkdir -p vendor/tool/node_modules", servedBy: marker, servedLockfile: "lock.txt" }],
          },
        ],
      }),
    );
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "declare a stale served dependency"]);
    const lax = run(["--only", "deps"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(lax.status, 0, `a stale served tree must skip loudly, not fail a human's run:\n${lax.out}`);
    assert.match(lax.stdout, new RegExp(baked), "the refusal must name the baked tree's lockfile hash");
    assert.match(lax.stdout, new RegExp(current), "the refusal must name the current lockfile's hash");
    assert.match(lax.stdout, /relaunch the launcher/);
    assert.doesNotMatch(lax.stdout, /provisioning vendor\/tool\/node_modules/, "a stale served tree must never be provisioned in place");
    assert.ok(!existsSync(join(dir, "vendor")), "a stale served tree must never be provisioned in place");
    const strict = run(["--only", "deps", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(strict.status, 1, "strict must refuse a stale served tree");
    assert.match(strict.out, /FAIL deps/);
  });
});
