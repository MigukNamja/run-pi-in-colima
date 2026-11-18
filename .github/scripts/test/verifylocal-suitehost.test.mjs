/**
 * Seam: .github/scripts/test/verifylocal-suitehost.test.mjs — the suite step's host contract: a bash
 * reporting 3.2 skips loudly with the install line (FAIL under --strict), 5.2 runs the
 * suite to green (#559), and a failing hint under the active egress deny names the deny
 * beside its install line (#568).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { PIN, run, withTempRepo } from "./verifylocal-helpers.mjs";

function withFakeBashReport(version, fn) {
  const bin = mkdtempSync(join(tmpdir(), "verifylocal-fakebash-"));
  const realBash = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim();
  const fake = join(bin, "bash");
  writeFileSync(
    fake,
    `#!/bin/sh\ncase "$*" in *BASH_VERSINFO*) printf '%s' '${version}'; exit 0 ;; esac\nexec ${JSON.stringify(realBash)} "$@"\n`,
    { mode: 0o755 },
  );
  try {
    return fn(fake, bin);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

function suiteRepoRun(extraEnv, args = ["--only", "suite"]) {
  return withTempRepo((dir, g, script) => {
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "pin.test.mjs"), PIN);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify(
        {
          version: 1,
          exempt: [],
          globalTriggers: ["domains.json"],
          contractSuites: [{ path: "test/pin.test.mjs", because: "the fixture's always-run cross-domain pin" }],
          domains: [
            {
              name: "app",
              paths: ["app.txt"],
              suite: [{ command: "node --test \"test/*.test.mjs\"", tap: true, bite: false, rootGlobs: ["test/*.test.mjs"] }],
              requires: [],
              contracts: [],
              contractlessBecause: "the fixture app publishes no contract; this field only satisfies the shape",
            },
          ],
        },
        null,
        2,
      ),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "the suite fixture");
    g("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "app.txt"), "change\n");
    g("add", "-A");
    g("commit", "-q", "-m", "touch the app");
    return run(args, { cwd: dir, script, env: { VERIFY_BASE: "main", ...extraEnv } });
  });
}

test("#559: a suite host whose bash reports 3.2 skips loudly with the install line, never a silent green", () => {
  withFakeBashReport("3.2.57", (fake, bin) => {
    const r = suiteRepoRun({ VERIFY_SUITE_BASH: fake, PATH: `${bin}:${process.env.PATH}` });
    assert.equal(r.status, 0, `a missing tool must skip, got:\n${r.out}`);
    assert.match(r.out, /install bash 4\.2\+: brew install bash \(macOS ships 3\.2 at \/bin\/bash; the tracer needs BASH_XTRACEFD\)/);
    assert.match(r.out, /SKIP suite — .*bash 4\.2\+/);
    assert.match(r.out, /0 passed, 0 failed, 1 skipped/);
  });
});

test("#559: --strict turns the bash 3.2 suite host into a FAILED step naming the install line", () => {
  withFakeBashReport("3.2.57", (fake, bin) => {
    const r = suiteRepoRun({ VERIFY_SUITE_BASH: fake, PATH: `${bin}:${process.env.PATH}` }, ["--only", "suite", "--strict"]);
    assert.equal(r.status, 1, `strict must refuse an untestable suite, got:\n${r.out}`);
    assert.match(r.out, /FAIL suite — the step cannot run here: .*bash 4\.2\+/);
    assert.match(r.out, /brew install bash/);
    assert.ok(!/SKIP suite/.test(r.out), "strict never reports the step as skipped");
    assert.match(r.out, /0 passed, 1 failed, 0 skipped/);
  });
});

test("#559: a suite host whose bash reports 5.2 runs the suite to green", () => {
  withFakeBashReport("5.2.15", (fake, bin) => {
    const r = suiteRepoRun({ VERIFY_SUITE_BASH: fake, PATH: `${bin}:${process.env.PATH}` });
    assert.equal(r.status, 0, `a qualifying bash must run the suite, got:\n${r.out}`);
    assert.match(r.stdout, /PASS suite/);
    assert.match(r.out, /PASS app/);
    assert.match(r.out, /1 passed, 0 failed, 0 skipped/);
  });
});

test("#568: a failing hint under the active egress deny names the deny beside the install line — the refusal names the mechanism", () => {
  withTempRepo((dir, g, script) => {
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify({
        version: 1,
        domains: [
          { name: "app", paths: ["app.mjs"], suite: [], contracts: [], requires: [{ path: "vendor/tool/node_modules", hint: "exit 7" }] },
        ],
      }),
    );
    g("add", "-A");
    g("commit", "-q", "-m", "declare a dependency that cannot provision");
    const denied = run(["--only", "deps", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main", RPI_EGRESS_DENIED_NS: "docker" } });
    assert.equal(denied.status, 1, denied.out);
    assert.match(denied.stdout, /FAIL deps — the step cannot run here: install exit 7/);
    assert.match(denied.stdout, /the egress deny is active \(docker\)/);
    assert.match(denied.stdout, /provisioning cannot download inside the denied phase; run the install outside the denied phase, then re-run the gate/);
    const open = run(["--only", "deps", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main" }, dropEnv: ["RPI_EGRESS_DENIED_NS"] });
    assert.equal(open.status, 1, open.out);
    assert.doesNotMatch(open.stdout, /egress deny is active/, "without the marker the install line stands alone — the fixture drops the marker rather than inheriting the one an active deny wrap forces into the whole suite (#613)");
  });
});
