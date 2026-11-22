import { test } from "node:test";
process.env.AFK_RUNPATH_GATE_ARGV ??= JSON.stringify(["true"]);
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gateStaging, gateStagingFromEnv, sessionBoundary, STAGING_BRANCH } from "../../src/afksync.mjs";
import { workReachedBoundary } from "../../src/afkoutcome.mjs";

const greenShapeGate = { argv: ["true"], timeoutSecs: 5 };
const greenGate = { gitVersion: "git version 2.39.5", bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 5 };
const redGate = { ...greenGate, testArgv: ["false"] };

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "afkgatestaging-"));
  const git = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\ntmp/\n");
  const probe = join(dir, "preflight-ran");
  writeFileSync(join(dir, "bin", "lib", "afksync.sh"), `#!/usr/bin/env bash\ntouch ${probe}\nexit 1\n`);
  copyFileSync(join(import.meta.dirname, "..", "fake-capture.cjs"), join(dir, "fake-capture.cjs"));
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  const commitOn = (branch, file, body = "work\n") => {
    git(["checkout", "-q", "-B", branch, branch === STAGING_BRANCH && git(["rev-parse", "--verify", "-q", STAGING_BRANCH]).status === 0 ? STAGING_BRANCH : "main"]);
    writeFileSync(join(dir, file), body);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", `change ${file}`]);
    git(["checkout", "-q", "main"]);
  };
  const rev = (ref) => git(["rev-parse", ref]).stdout.trim();
  return { dir, git, probe, commitOn, rev, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function gate(h, opts = {}) {
  let text = "";
  const r = await gateStaging({ repoRoot: h.dir, shapeGate: greenShapeGate, suiteGate: greenGate, out: { write: (s) => (text += s) }, ...opts });
  return { r, text };
}

test("#823 the flag defaults off and reads AFK_GATE_STAGING", () => {
  assert.equal(gateStagingFromEnv({}), false);
  assert.equal(gateStagingFromEnv({ AFK_GATE_STAGING: "0" }), false);
  assert.equal(gateStagingFromEnv({ AFK_GATE_STAGING: "1" }), true);
  assert.equal(gateStagingFromEnv({ AFK_GATE_STAGING: "true" }), true);
});

test("#823 a green staging gates as a candidate over the pinned main: no merge, no preflight, no onLanded", async () => {
  const h = fixture();
  try {
    h.commitOn(STAGING_BRANCH, "a.txt");
    const main = h.rev("main");
    let landed = false;
    const { r, text } = await gate(h, { onLanded: () => { landed = true; } });
    assert.equal(r.outcome, "staged", text);
    assert.equal(r.pinnedMain, main);
    assert.equal(r.commits, 1);
    assert.equal(h.git(["rev-parse", `${r.candidate}^1`]).stdout.trim(), main);
    assert.equal(h.git(["rev-parse", `${r.candidate}^2`]).stdout.trim(), h.rev(STAGING_BRANCH));
    assert.equal(h.rev("main"), main, "main never moves");
    assert.equal(landed, false);
    assert.equal(existsSync(h.probe), false, "the host preflight never ran");
    assert.notEqual(h.rev(STAGING_BRANCH), null, "staging stays");
  } finally {
    h.cleanup();
  }
});

test("#823 a dirty host tree mid-run is no refusal", async () => {
  const h = fixture();
  try {
    h.commitOn(STAGING_BRANCH, "a.txt");
    writeFileSync(join(h.dir, "base.txt"), "dirty\n");
    const { r } = await gate(h);
    assert.equal(r.outcome, "staged");
    assert.equal(readFileSync(join(h.dir, "base.txt"), "utf8"), "dirty\n");
  } finally {
    h.cleanup();
  }
});

test("#823 main moving mid-run is no error: the candidate is built over the new main", async () => {
  const h = fixture();
  try {
    h.commitOn(STAGING_BRANCH, "a.txt");
    h.commitOn("main", "m.txt");
    const { r } = await gate(h);
    assert.equal(r.outcome, "staged");
    assert.equal(r.pinnedMain, h.rev("main"));
  } finally {
    h.cleanup();
  }
});

test("#823 a merge-tree conflict is its own outcome, not a refusal", async () => {
  const h = fixture();
  try {
    h.commitOn(STAGING_BRANCH, "base.txt", "staging\n");
    h.commitOn("main", "base.txt", "main\n");
    const { r, text } = await gate(h);
    assert.equal(r.outcome, "conflict");
    assert.equal(r.kind, null);
    assert.equal(r.pinnedMain, h.rev("main"));
    assert.match(text, /neither green nor red/);
    assert.equal(workReachedBoundary(r), true);
  } finally {
    h.cleanup();
  }
});

test("#823 a red gate refuses with the kind today's mapping reads", async () => {
  const h = fixture();
  try {
    h.commitOn(STAGING_BRANCH, "a.txt");
    const { r } = await gate(h, { suiteGate: redGate });
    assert.deepEqual([r.outcome, r.kind, r.pinnedMain], ["refused", "suite", h.rev("main")]);
  } finally {
    h.cleanup();
  }
});

test("#823 nothing on staging is nothing-to-sync", async () => {
  const h = fixture();
  try {
    assert.equal((await gate(h)).r.outcome, "nothing-to-sync");
    h.git(["branch", STAGING_BRANCH]);
    assert.equal((await gate(h)).r.outcome, "nothing-to-sync");
  } finally {
    h.cleanup();
  }
});

test("#823 sessionBoundary routes on the flag", async () => {
  const h = fixture();
  try {
    h.commitOn(STAGING_BRANCH, "a.txt");
    const on = await sessionBoundary({ repoRoot: h.dir, gateStaging: true, shapeGate: greenShapeGate, suiteGate: greenGate });
    assert.equal(on.outcome, "staged");
    const off = await sessionBoundary({ repoRoot: h.dir, shapeGate: greenShapeGate, suiteGate: greenGate });
    assert.equal(off.outcome, "refused");
    assert.equal(off.kind, "preflight", "flag off keeps today's boundary: the preflight stub refuses");
  } finally {
    h.cleanup();
  }
});
