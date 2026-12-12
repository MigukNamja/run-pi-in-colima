/**
 * The report suite family's one import surface (#667 cleave of
 * bin/lib/test/report.test.mjs): the repo-root and bin/report.sh paths, the
 * stub/fixture/run/green harness over the fake tool binaries, and the git
 * and scoping fixtures the health-family siblings share. Test bodies live
 * in the topic siblings.
 */

import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bashcovStubLines, npmStubLines, repowiseStubLines, skipProbeSource, v8EmitLines } from "./report-stubs.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";


const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, "bin", "report.sh");
function stub(dir, name, body) {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  return p;
}

function fixture(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "report-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const repowise = stub(bin, "repowise", repowiseStubLines().join("\n"));
  const npm = stub(bin, "npm", npmStubLines(v8EmitLines(opts.v8 !== false)).join("\n"));
  if (opts.probe) writeFileSync(join(bin, "skip-probe.test.mjs"), skipProbeSource());
  const bashcov = stub(bin, "bashcov.sh", bashcovStubLines(opts.table !== false).join("\n"));
  return { dir, repowise, npm, bashcov };
}

function run(args, env = {}, cwd = ROOT) {
  return spawnSync("bash", [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function green(f, extra = {}) {
  return {
    REPORT_REPOWISE: f.repowise,
    REPORT_NPM: f.npm,
    REPORT_BASHCOV: f.bashcov,
    REPORT_BASE: "HEAD",
    ...extra,
  };
}

function repowiseFreePath(extra = "") {
  const free = process.env.PATH.split(":").filter((d) => d !== "" && !existsSync(join(d, "repowise")));
  return [extra, ...free].filter((d) => d !== "").join(":");
}

function gitFixture(opts = {}) {
  const f = fixture(opts);
  const id = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const seeded = spawnSync("git", ["init", "-q", f.dir], { encoding: "utf8" });
  assert.equal(seeded.status, 0, `git init failed: ${seeded.stderr || seeded.error}`);
  mkdirSync(join(f.dir, "afk-run", "src"), { recursive: true });
  writeFileSync(join(f.dir, "afk-run", "src", "afkqueue.mjs"), "export const q = 1;\n");
  f.v8tolcov = join(f.dir, "bin", "v8tolcov.mjs");
  writeFileSync(
    f.v8tolcov,
    [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'const i = process.argv.indexOf("--out");',
      'const out = i !== -1 ? process.argv[i + 1] : ".";',
      'mkdirSync(out, { recursive: true });',
      'writeFileSync(out + "/js-lcov.info", "TN:js\\nSF:afk-run/src/afkqueue.mjs\\nDA:1,1\\nLF:1\\nLH:1\\nend_of_record\\n");',
      'writeFileSync(out + "/js-summary.txt", "1 file, 1 line, 100%\\n");',
    ].join("\n") + "\n",
  );
  const committed = spawnSync("git", ["-C", f.dir, "commit", "--allow-empty", "-q", "-m", "fixture"], { env: { ...process.env, ...id } });
  assert.equal(committed.status, 0, `git commit failed: ${committed.stderr || committed.error}`);
  return f;
}

function scopingFixture(opts = {}) {
  const f = gitFixture(opts);
  mkdirSync(join(f.dir, "bin", "lib", "slice"), { recursive: true });
  copyFileSync(join(ROOT, "bin", "lib", "slice", "shipmanifest.sh"), join(f.dir, "bin", "lib", "slice", "shipmanifest.sh"));
  cpTree(join(ROOT, "bin", "lib", "slice", "shipmanifestlib"), join(f.dir, "bin", "lib", "slice", "shipmanifestlib"), { recursive: true });
  if (opts.renderedModule) {
    const manifest = join(f.dir, "bin", "lib", "slice", "shipmanifest.sh");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace('"vmguard-docker.mjs"\n)', `"vmguard-docker.mjs"\n  "${opts.renderedModule}"\n)`));
  }
  if (opts.health) writeFileSync(join(f.dir, "bin", "health.json"), JSON.stringify(opts.health) + "\n");
  return f;
}

function realHealthTools() {
  return {
    REPORT_HEALTHSCOPE: join(ROOT, "harness", "lib", "healthscope.mjs"),
    REPORT_HEALTHPAIRS: join(ROOT, "harness", "lib", "healthpairs.sh"),
  };
}

export { ROOT, SCRIPT, stub, fixture, run, green, repowiseFreePath, gitFixture, scopingFixture, realHealthTools };
