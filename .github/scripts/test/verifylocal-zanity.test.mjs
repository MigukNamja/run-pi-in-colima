/**
 * Seam: .github/scripts/test/verifylocal-zanity.test.mjs — the mirror's zanity step (#1477): a missing binary is
 * a host tool gap, a version off the tools.list pin or an exit other than 0 or 1 is a refusal, and the
 * check runs over the whole tree whatever the diff touches.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { run, withTempRepo } from "./verifylocal-helpers.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const PIN_ROW = "zanity|binary|0.7.22|v0.7.22|benomahony/zanity|zanity-linux-{arch}|-|x|y|-\n";

function provision(dir, g) {
  mkdirSync(join(dir, "vito", "cezar", "lib"), { recursive: true });
  writeFileSync(join(dir, "vito", "cezar", "lib", "tools.list"), PIN_ROW);
  cpSync(join(ROOT, ".github", "scripts", "zanity-ratchet.mjs"), join(dir, ".github", "scripts", "zanity-ratchet.mjs"));
  cpSync(join(ROOT, ".github", "scripts", "gateverdict.mjs"), join(dir, ".github", "scripts", "gateverdict.mjs"));
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "provision"]);
}

function fakeZanity(version, checkStatus) {
  const dir = mkdtempSync(join(tmpdir(), "verifylocal-zanity-"));
  const log = join(dir, "calls.log");
  writeFileSync(
    join(dir, "zanity"),
    `#!/usr/bin/env bash\nif [ "$1" = "--version" ]; then echo "zanity ${version}"; exit 0; fi\necho "$*" >> "${log}"\nexit ${checkStatus}\n`,
  );
  chmodSync(join(dir, "zanity"), 0o755);
  return { dir, log };
}

function fakeProdError(version) {
  const dir = mkdtempSync(join(tmpdir(), "verifylocal-zanityprod-"));
  const log = join(dir, "calls.log");
  writeFileSync(
    join(dir, "zanity"),
    `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then echo "zanity ${version}"; exit 0; fi
echo "$*" >> "${log}"
case "$*" in
  *"--production"*)
    case "$*" in
      *--json*) echo '[{"path":"app.mjs","line":3,"severity":"error","rule":"assertion-density","message":"it needs two assertions","fix":"assert the contract"}]' ;;
      *) echo "app.mjs:3 assertion-density: it needs two assertions" ;;
    esac
    exit 1 ;;
  *--json*) echo '{"findings":[{"path":"app.mjs","line":9,"severity":"warning","rule":"long-function","classification":"existing"}]}' ;;
  *) exit 0 ;;
esac
`,
  );
  chmodSync(join(dir, "zanity"), 0o755);
  return { dir, log };
}

function stepRun(dir, fake, args = []) {
  const env = { VERIFY_BASE: "main", PATH: `${fake.dir}:${process.env.PATH}` };
  return run(["--only", "zanity", ...args], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env });
}

test("#1477: a clean tree passes, and a push touching one other file still runs the whole-tree check", () => {
  withTempRepo((dir, g) => {
    provision(dir, g);
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "one other file"]);
    const fake = fakeZanity("0.7.22", 0);
    try {
      const r = stepRun(dir, fake);
      assert.equal(r.status, 0, r.out);
      assert.match(r.stdout, /PASS zanity/);
      assert.equal(
        readFileSync(fake.log, "utf8").trim().split("\n").join(" | "),
        "check . --production --fail-on error | check . --baseline .zanity-baseline.json --new-only --fail-on warning",
        "the zero-tolerance pass runs first and the inherited-warnings pass follows it",
      );
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });
});

test("#1477: a new finding (exit 1) fails the step", () => {
  withTempRepo((dir, g) => {
    provision(dir, g);
    const fake = fakeZanity("0.7.22", 1);
    try {
      const r = stepRun(dir, fake);
      assert.equal(r.status, 1, r.out);
      assert.match(r.stdout, /FAIL zanity/);
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });
});

test("a --production error refuses the commit whatever the baseline holds, and the warnings pass never runs", () => {
  withTempRepo((dir, g) => {
    provision(dir, g);
    const fake = fakeProdError("0.7.22");
    try {
      const r = stepRun(dir, fake);
      assert.equal(r.status, 1, r.out);
      assert.match(r.stdout, /FAIL zanity/);
      assert.match(r.out, /zero tolerance: a --production error refuses whatever \.zanity-baseline\.json holds/);
      assert.match(
        r.out,
        /"gate":"zanity","status":"fail","reason":"1 --production error\(s\), which no baseline entry covers"[^\n]*"path":"app\.mjs","line":3,"severity":"error","rule":"assertion-density"/,
        `the verdict names the error the zero-tolerance layer refused: ${r.out}`,
      );
      assert.ok(!readFileSync(fake.log, "utf8").includes("--baseline"), `the inherited-warnings pass ran behind a failure: ${readFileSync(fake.log, "utf8")}`);
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });
});

test("#1477: an exit other than 0 or 1 is a failure, never a pass", () => {
  withTempRepo((dir, g) => {
    provision(dir, g);
    const fake = fakeZanity("0.7.22", 2);
    try {
      const r = stepRun(dir, fake);
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /zanity exited 2/);
      assert.match(r.stdout, /FAIL zanity/);
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });
});

test("#1477: a version off the tools.list pin is refused naming both versions, and the check never runs", () => {
  withTempRepo((dir, g) => {
    provision(dir, g);
    const fake = fakeZanity("0.7.23", 0);
    try {
      const r = stepRun(dir, fake);
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /zanity version is 0\.7\.23 but vito\/cezar\/lib\/tools\.list pins 0\.7\.22/);
      assert.throws(() => readFileSync(fake.log, "utf8"), "the check did not run");
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });
});

test("#1560: a shadowing zanity is named with every other zanity on PATH and the one that has the pin", () => {
  withTempRepo((dir, g) => {
    provision(dir, g);
    const first = fakeZanity("0.7.21", 0);
    const second = fakeZanity("0.7.22", 0);
    try {
      const env = { VERIFY_BASE: "main", PATH: `${first.dir}:${second.dir}:${process.env.PATH}` };
      const both = run(["--only", "zanity"], { cwd: dir, script: join(dir, ".github", "scripts", "verify-local.sh"), env });
      assert.equal(both.status, 1, both.out);
      assert.match(both.out, /zanity version is 0\.7\.21 but .* pins 0\.7\.22/);
      assert.ok(both.out.includes(`ran ${first.dir}/zanity`), both.out);
      assert.ok(both.out.includes(`${second.dir}/zanity (0.7.22)`), both.out);
      assert.ok(both.out.includes(`${second.dir}/zanity has the pin 0.7.22 and ${first.dir}/zanity shadows it`), both.out);
      assert.throws(() => readFileSync(first.log, "utf8"));
      assert.throws(() => readFileSync(second.log, "utf8"));
    } finally {
      rmSync(first.dir, { recursive: true, force: true });
      rmSync(second.dir, { recursive: true, force: true });
    }
  });
});

test("#1477: a missing binary is a SKIP, and under --strict a FAIL whose hint line starts with install", () => {
  withTempRepo((dir, g) => {
    provision(dir, g);
    const home = mkdtempSync(join(tmpdir(), "verifylocal-home-"));
    const bin = mkdtempSync(join(tmpdir(), "verifylocal-bin-"));
    try {
      for (const tool of ["git", "mktemp", "dirname", "sed", "head"]) {
        const found = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
        if (found) symlinkSync(found, join(bin, tool));
      }
      const script = join(dir, ".github", "scripts", "verify-local.sh");
      const env = { VERIFY_BASE: "main", PATH: bin, HOME: home };
      const loose = run(["--only", "zanity"], { cwd: dir, script, env });
      assert.equal(loose.status, 0, loose.out);
      assert.match(loose.stdout, /SKIP zanity — install zanity 0\.7\.22/);
      const strict = run(["--only", "zanity", "--strict"], { cwd: dir, script, env });
      assert.equal(strict.status, 1, strict.out);
      assert.match(strict.out, /^[ \t]*FAIL[ \t]+zanity[ \t]+—[ \t]+the step cannot run here:[ \t]*install zanity 0\.7\.22/m);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
