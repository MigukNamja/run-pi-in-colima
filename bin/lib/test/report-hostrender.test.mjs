/**
 * #505: the host-render note — a stale, missing, unreadable or malformed
 * .sandcastle stamp adds one note row naming the file and the runnable
 * remedy, and never changes the verdict.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, fixture, green, run } from "./report-helpers.mjs";
import { writeStampValues } from "../../../harness/lib/stampvalues.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const HOST_STAMP = (sha) => `FROM scratch\n# render stamp: tpl Dockerfile.tpl sha256:${sha} — template changed? run bin/init-repo.sh\n`;
const HOST_NOTE = (f) => `- **NOTE** \`host render\` — .sandcastle/${f} host render stale — ./bin/init-repo.sh . --skip-build`;

function pimirrorShas() {
  const r = spawnSync(
    "bash",
    [
      "-c",
      [
        "set -euo pipefail",
        `source ${JSON.stringify(join(ROOT, "bin", "lib", "image", "pimirror.sh"))}`,
        'printf "%s\\n" "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"',
      ].join("\n"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `pimirror stamp probe failed: ${r.stderr}`);
  const [df, afk] = r.stdout.split("\n");
  return { df, afk };
}

function hostState(opts = {}) {
  const f = fixture(opts.stubOpts);
  const repo = join(f.dir, "repo");
  mkdirSync(join(repo, "bin", "lib", "image"), { recursive: true });
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  copyFileSync(join(ROOT, "bin", "lib", "image", "pimirror.sh"), join(repo, "bin", "lib", "image", "pimirror.sh"));
  cpTree(join(ROOT, "bin", "lib", "image", "pimirrorlib"), join(repo, "bin", "lib", "image", "pimirrorlib"), { recursive: true });
  writeStampValues(join(repo, "bin", "lib", "image", "pimirrorlib"));
  Object.entries(opts.host ?? {}).forEach(([name, content]) => {
    writeFileSync(join(repo, ".sandcastle", name), content);
  });
  const g = spawnSync("git", ["init", "-q"], { cwd: repo, encoding: "utf8" });
  assert.equal(g.status, 0, g.stderr);
  return { ...f, repo };
}

test("#505: a stale host render adds one note row naming the file and the runnable remedy, and the verdict never changes", () => {
  const shas = pimirrorShas();
  const f = hostState({
    host: {
      "Dockerfile": HOST_STAMP("0".repeat(64)),
      "Dockerfile.afk": HOST_STAMP(shas.afk),
    },
  });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr, "stale host-render state is a note, never a failed run");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.ok(summary.includes(HOST_NOTE("Dockerfile")), `the note must name the stale file and the remedy:\n${summary}`);
    assert.ok(!summary.includes(HOST_NOTE("Dockerfile.afk")), "a fresh render gets no note");
    assert.equal([...summary.matchAll(/^- \*\*NOTE\*\* `host render`/gm)].length, 1, "exactly one note row for the one stale file");
    assert.match(summary, /2 passed, 0 failed, 1 skipped/, "the note is not a step — the verdict counts are untouched");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#505: missing, unreadable or malformed .sandcastle state produces the same note, never a pass/fail", () => {
  const f = hostState({
    host: {
      "Dockerfile": HOST_STAMP("deadbeef"),
    },
  });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr, "malformed or missing host-render state is a note, never a failed run");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.ok(summary.includes(HOST_NOTE("Dockerfile")), `the malformed stamp's note is the same note as the stale one:\n${summary}`);
    assert.ok(summary.includes(HOST_NOTE("Dockerfile.afk")), `the missing file's note is the same note as the stale one:\n${summary}`);
    assert.match(summary, /2 passed, 0 failed, 1 skipped/, "the note is not a step — the verdict counts are untouched");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
