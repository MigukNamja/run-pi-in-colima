import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SRC, diffcovFixture, commitBranch, lcov } from "./diffcov-fixture.mjs";

const { scoreDiffCoverage } = await import(join(SRC, "diffcov.mjs"));

test("#654 scope: added test lines and bin/ shell are skipped entirely; hand-written shell outside bin/ refuses untraceable", () => {
  const h = diffcovFixture();
  try {
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([]));
    const tree1 = commitBranch(h, "scripts/run.sh", "#!/usr/bin/env bash\necho hi\n");
    h.git(["checkout", "-q", "main"]);
    let v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree1, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "untraceable", "shell outside bin/ has no tracer at the boundary — a human's repair, not a test's (#674)");
    assert.deepEqual(v.shellFiles, ["scripts/run.sh"], "the refusal names the file");
    assert.match(v.repair, /human lands it/);
    assert.match(v.repair, /bashcov\.sh:100/, "the repair states the actual cause: the shell tracer normalizes bin/ alone");
    const tree2 = commitBranch(h, "bin/lib/tool.sh", "#!/usr/bin/env bash\n:\n");
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree2, lcovPath });
    assert.equal(v.verdict, "pass", "bin/ is out of scope — nothing to judge");
    assert.equal(v.judged.files, 0);
    const tree3 = commitBranch(h, "test/new.test.mjs", "import test from 'node:test';\ntest('x', () => {});\n");
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree3, lcovPath: join(h.dir, "absent.info") });
    assert.equal(v.verdict, "pass", "a test-only diff has no in-scope files — nothing is judged, the missing capture is never consulted");
    const tree4 = commitBranch(h, "test/helpers/thing.sh", "#!/usr/bin/env bash\n:\n");
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree4, lcovPath: join(h.dir, "absent.info") });
    assert.equal(v.verdict, "pass", "test/ shell is out of scope on the same segment rule as a test .mjs — a fixture helper is never a human landing");
    assert.equal(v.judged.files, 0);
  } finally {
    h.cleanup();
  }
});

test("#674 the exempt wiring paths are judged by name: .github/scripts/verify-local.sh passes and is named in the verdict, an unlisted script next to it still refuses", () => {
  const h = diffcovFixture();
  try {
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([]));
    const exempt = commitBranch(h, ".github/scripts/verify-local.sh", "#!/usr/bin/env bash\necho verify\n");
    h.git(["checkout", "-q", "main"]);
    let v = scoreDiffCoverage({ root: h.dir, base: "main", head: exempt, lcovPath });
    assert.equal(v.verdict, "pass", "the mirror's wiring is exempt by name, not refused by prefix");
    assert.deepEqual(v.exemptShell, [".github/scripts/verify-local.sh"], "the exemption is visible in the verdict, never silent");
    assert.match(v.detail, /is exempt wiring/);
    const unlisted = commitBranch(h, ".github/scripts/sneak.sh", "#!/usr/bin/env bash\n:\n");
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: unlisted, lcovPath });
    assert.equal(v.kind, "untraceable", "a new script in the same directory is not exempt — the list is enumerated, not a prefix");
  } finally {
    h.cleanup();
  }
});

test("#674 --scope-check answers before the night, with no capture at all: exit 0 for an exempt/`.mjs` diff, exit 1 naming the untraceable file", () => {
  const h = diffcovFixture();
  try {
    const cli = join(SRC, "diffcov.mjs");
    const run = (head) => spawnSync(process.execPath, [cli, "--scope-check", "--root", h.dir, "--base", "main", "--head", head], { encoding: "utf8", env: { ...process.env, AFK_HUMAN_ONLY: "1" } });
    const clean = commitBranch(h, "mod.mjs", "export const x = 1;\n");
    h.git(["checkout", "-q", "main"]);
    let r = run(clean);
    assert.equal(r.status, 0, "a .mjs-only diff passes the scope check without a capture: " + r.stderr);
    assert.match(r.stderr, /scope check only/);
    const wiring = commitBranch(h, ".github/scripts/verify-local.sh", "#!/usr/bin/env bash\n:\n");
    r = run(wiring);
    assert.equal(r.status, 0, "the exempt wiring path is not an untraceable refusal: " + r.stderr);
    const bad = commitBranch(h, "scripts/run.sh", "#!/usr/bin/env bash\n:\n");
    r = run(bad);
    assert.equal(r.status, 1, "the scope check refuses the untraceable file before any night is spent");
    assert.match(r.stderr, /refuse \(untraceable\)/);
    assert.match(r.stderr, /scripts\/run\.sh/);
  } finally {
    h.cleanup();
  }
});

test("#654 the CLI refuses to run without its required flags: usage on stderr, exit 2", () => {
  const cli = spawnSync(process.execPath, [join(SRC, "diffcov.mjs")], { encoding: "utf8" });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /^usage: node diffcov\.mjs --root <repo>/);
});

test("#654 an --json path that cannot be written is a could-not-run exit, never a swallow", () => {
  const h = diffcovFixture();
  try {
    const tree = commitBranch(h, "mod9.mjs", "export const a = 1;\n");
    h.git(["checkout", "-q", "main"]);
    writeFileSync(join(h.dir, "blocker"), "a file where a directory is needed\n");
    const cli = spawnSync(
      process.execPath,
      [join(SRC, "diffcov.mjs"), "--root", h.dir, "--base", "main", "--head", tree, "--lcov", "nope.info", "--json", join(h.dir, "blocker", "verdict.json")],
      { encoding: "utf8" },
    );
    assert.equal(cli.status, 2, cli.stderr);
    assert.match(cli.stderr, /cannot write --json/);
  } finally {
    h.cleanup();
  }
});
