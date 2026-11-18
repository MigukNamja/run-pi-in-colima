import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runQueue } from "../src/afkqueue.mjs";
import { classifyMergeFailure, defaultShapeGate, endOfRunSync, mergeBlockedLabel, nonFfRepair, printRefusal, pruneCoverageCapturesBestEffort, readEgressDenyPlan, reconcileSubject, runCandidateHostGate, runCoverageGate, STAGING_BRANCH, tryReadJsonFile, versionAtLeast } from "../src/afksync.mjs";
import { renderedEntryPath } from "../../harness/lib/renderedentry.mjs"; import { GOLDEN_PIN, pinRegex } from "../../harness/lib/humanonlypins.mjs"; import { queueSource } from "./queuesource.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const AFKSYNC_SH = resolve(ROOT, "bin", "lib", "afksync.sh");
const MAIN_MTS = renderedEntryPath("main.mts");
const OUTCOME_MJS = resolve(import.meta.dirname, "..", "src", "afkoutcome.mjs");
const AFK_TPL = resolve(ROOT, "bin", "lib", "tpl", "afk.sh.tpl");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const BRANCH = STAGING_BRANCH;

const greenShapeGate = { argv: ["true"], timeoutSecs: 5 };
const redShapeGate = { argv: ["sh", "-c", "echo 'CRITICAL src/hotspot.mjs:12 fn_runsPostRefusal CCN 25 (was 20)' >&2; exit 1"], timeoutSecs: 5 };
const skipShapeGate = { argv: ["sh", "-c", "echo '== health'; echo '   SKIP health — install repowise: uv tool install repowise'; exit 0"], timeoutSecs: 5 };

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "afksynrunner-"));
  const sh = (args) => spawnSync("bash", ["-c", args], { cwd: dir, encoding: "utf8" });
  const git = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  sh("mkdir -p bin/lib .sandcastle");
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\n");
  copyFileSync(AFKSYNC_SH, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(join(import.meta.dirname, "fake-capture.cjs"), join(dir, "fake-capture.cjs"));
  const init = git(["init", "-q", "-b", "main"]);
  assert.equal(init.status, 0, init.stderr);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return {
    dir,
    git,
    sh,
    rev: (ref) => {
      const r = git(["rev-parse", "--verify", "--quiet", ref]);
      return r.status === 0 ? r.stdout.trim() : null;
    },
    commitOn: (file = null) => {
      git(["checkout", "-q", "-B", BRANCH]);
      writeFileSync(join(dir, file ?? `f-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.txt`), "work\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "agent work"]);
      const tip = git(["rev-parse", "HEAD"]).stdout.trim();
      git(["checkout", "-q", "main"]);
      return tip;
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function collector() {
  const chunks = [];
  return { stream: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

async function runSync(h, opts = {}) {
  const c = collector();
  if (opts.suiteGate && opts.suiteGate.captureArgv === undefined) {
    opts.suiteGate.captureArgv = ["node", "fake-capture.cjs"];
  }
  const withBash = opts.suiteGate ? { ...opts, suiteGate: { bashVersion: "5.2.15", ...opts.suiteGate } } : opts;
  const r = await endOfRunSync({ repoRoot: h.dir, shapeGate: greenShapeGate, out: c.stream, ...withBash });
  return { r, stderr: c.text() };
}


test("#627 a declared-red night lands a candidate that adds no container failure, and refuses one that does", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn();
    const seen = [];
    const ok = await runSync(h, {
      suiteGate: greenGate,
      declaredRed: { baseline: { steps: ["suite"], tests: [] }, check: async ({ commit }) => { seen.push(commit); return { grown: [] }; } },
    });
    assert.equal(ok.r.outcome, "synced", `stderr: ${ok.stderr}`);
    assert.deepEqual(seen, [tip], "the container check ran on exactly the tree that published");
    assert.match(ok.stderr, /the declared-red container check passed/);
    assert.equal(h.rev("main"), tip);

    const h2 = fixture();
    try {
      const base2 = h2.rev("main");
      h2.commitOn();
      const checks = [];
      const worse = await runSync(h2, {
        suiteGate: greenGate,
        declaredRed: {
          baseline: { steps: ["suite"], tests: [] },
          check: async ({ commit }) => {
            checks.push(commit);
            return { grown: ["the step comments fails now and did not at launch"] };
          },
        },
      });
      assert.equal(worse.r.outcome, "refused", `stderr: ${worse.stderr}`);
      assert.equal(worse.r.kind, "container", "a grown container failure is its own refusal kind, routed by #570's classification");
      assert.equal(h2.rev("main"), base2, "main never moves for a tree the container reads worse than its launch");
      assert.notEqual(h2.rev(BRANCH), null, "the work strands rather than publishing");
      assert.match(worse.r.detail, /the step comments fails now/);
      assert.match(worse.stderr, /the container got worse than the launch's declared red/);
    } finally {
      h2.cleanup();
    }

    const h3 = fixture();
    try {
      const base3 = h3.rev("main");
      h3.commitOn();
      let consulted = false;
      const red = await runSync(h3, {
        suiteGate: { argv: ["sh", "-c", "echo 'not ok 1 - a suite failure' >&2; exit 1"], timeoutSecs: 5 },
        shapeGate: greenShapeGate,
        declaredRed: { baseline: { steps: [], tests: [] }, check: async () => { consulted = true; return { grown: [] }; } },
      });
      assert.equal(red.r.outcome, "refused");
      assert.equal(red.r.kind, "suite", "the host gate's own refusal keeps its kind");
      assert.equal(consulted, false, "the container comparison never overrides a red host gate — it can only refuse, never authorize");
      assert.equal(h3.rev("main"), base3);
    } finally {
      h3.cleanup();
    }

    const h5 = fixture();
    try {
      const base5 = h5.rev("main");
      h5.commitOn();
      const unwired = await runSync(h5, { suiteGate: greenGate, declaredRed: { baseline: { steps: ["suite"], tests: [] } } });
      assert.equal(unwired.r.outcome, "refused", "a declared-red launch with no callable check fails closed, never open");
      assert.equal(unwired.r.kind, "container");
      assert.match(unwired.r.detail, /not callable/);
      assert.equal(h5.rev("main"), base5, "the fail-open configuration never publishes");
    } finally {
      h5.cleanup();
    }

    const h4 = fixture();
    try {
      const base4 = h4.rev("main");
      h4.commitOn();
      const flaky = await runSync(h4, {
        suiteGate: greenGate,
        declaredRed: { baseline: { steps: [], tests: [] }, check: async () => { throw new Error("the container vanished"); } },
      });
      assert.equal(flaky.r.outcome, "refused", "a check that cannot answer fails closed");
      assert.equal(flaky.r.kind, "container");
      assert.match(flaky.r.detail, /the container check crashed/);
      assert.equal(h4.rev("main"), base4);
    } finally {
      h4.cleanup();
    }
  } finally {
    h.cleanup();
  }
});

test("ff-only happy path: the staging branch lands on main and is deleted, only after the merge", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn();
    assert.notEqual(tip, base);
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.deleted, true, "the resolve path deletes the staging branch after the merge landed");
    assert.equal(r.kind, null);
    assert.ok(r.commits >= 1);
    assert.equal(h.rev("main"), tip, "main fast-forwarded to the branch tip");
    assert.equal(h.rev(BRANCH), null, "the branch is gone");
    assert.match(stderr, /AFK sync: .*fast-forwarded into main/);
    assert.match(stderr, /staging branch deleted/);
    assert.match(stderr, /testing the whole tree before landing/, "the fast-forward tests the staging tip's tree before it publishes (#541)");
    assert.doesNotMatch(stderr, /testing the merged tree/, "only the non-ff path tests a merged tree");
  } finally {
    h.cleanup();
  }
});

test("the rebase path announces the wait before it starts: one console-visible line names the branch, the host branch and the bound", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], timeoutSecs: 7 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const line = stderr.split("\n").find((l) => l.includes("testing the rebased tree"));
    assert.ok(line, `the wait is announced before the silent gate:\n${stderr}`);
    assert.match(line, /^==> The AFK run/, "the console filter admits only `==> The AFK run` lines — an unprefixed line is invisible on the terminal");
    assert.match(line, /afk\/staging rebases onto main's tip/);
    assert.match(line, /one gated attempt/, "the line names the one-attempt rule itself");
    assert.match(line, /up to 7s each/, "the bound is the gate's own timeoutSecs, never an invented number");
    assert.ok(stderr.indexOf(line) < stderr.indexOf("landed by fast-forward"), "the announcement precedes the verdict, not the other way round");
  } finally {
    h.cleanup();
  }
});

test("already up to date: a staging branch at main syncs as a no-op and is deleted", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]);
    const { r } = await runSync(h);
    assert.equal(r.outcome, "synced");
    assert.equal(r.commits, 0);
    assert.equal(r.deleted, true, "'Already up to date' is a successful merge — the branch dies after it");
    assert.equal(h.rev(BRANCH), null);
  } finally {
    h.cleanup();
  }
});

test("no staging branch: nothing to sync, nothing deleted, no guide", async () => {
  const h = fixture();
  try {
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "nothing-to-sync");
    assert.equal(r.deleted, false);
    assert.equal(stderr, "", "a silent no-op must not print a refusal guide");
  } finally {
    h.cleanup();
  }
});


test("dirty tree (dirtied during the run): the module's named repair relayed VERBATIM, branch survives", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n");
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight");
    assert.equal(r.deleted, false);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
    const direct = spawnSync("bash", [AFKSYNC_SH, "--preflight"], { cwd: h.dir, encoding: "utf8" });
    assert.equal(direct.status, 1);
    assert.ok(stderr.includes(direct.stderr.trim()), `the relay must carry the module's named repair verbatim\nguide:\n${stderr}\nmodule:\n${direct.stderr}`);
    assert.match(stderr, /uncommitted changes in this clone/);
    assert.match(stderr, /commits are safe on the staging branch/);
    assert.match(stderr, /git merge --ff-only afk\/staging/);
    assert.match(stderr, /git branch -d afk\/staging/);
    assert.match(stderr, /never stashes, resets, or aborts on its own/);
  } finally {
    h.cleanup();
  }
});

test("mid-merge (MERGE_HEAD left by an interactive session): classified via the shared preflight, branch survives", async () => {
  const h = fixture();
  try {
    h.commitOn();
    h.git(["checkout", "-q", "-b", "side", "main"]);
    writeFileSync(join(h.dir, "base.txt"), "side\n");
    h.git(["commit", "-qam", "side work"]);
    h.git(["checkout", "-q", "main"]);
    writeFileSync(join(h.dir, "base.txt"), "main\n");
    h.git(["commit", "-qam", "main work"]);
    const m = h.git(["merge", "--no-commit", "--no-ff", "side"]);
    assert.ok(m.status !== 0 || h.rev("MERGE_HEAD"), "fixture must be mid-merge");
    assert.ok(h.rev("MERGE_HEAD"), "MERGE_HEAD must be set");
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight");
    assert.match(stderr, /a merge is already in progress/);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
  } finally {
    h.cleanup();
  }
});


function runSyncInChild(h, extraOpts = "") {
  const f = join(h.dir, "sync-child.mjs");
  writeFileSync(f, `import { endOfRunSync } from ${JSON.stringify(resolve(import.meta.dirname, "..", "src", "afksync.mjs"))};
const r = await endOfRunSync({ repoRoot: process.argv[2], shapeGate: { argv: ["true"], timeoutSecs: 5 }${extraOpts ? `, ${extraOpts}` : ""} });
process.stdout.write(JSON.stringify(r));
`);
  const r = spawnSync(process.execPath, [f, h.dir], { cwd: h.dir, encoding: "utf8" });
  rmSync(f, { force: true });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  return { result: JSON.parse(r.stdout), stderr: r.stderr };
}

const countOf = (s, re) => (s.match(re) ?? []).length;

function plantCapture(h, tree) {
  const dir = join(h.dir, ".sandcastle", "logs", "coverage-capture");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${tree}.info`), "");
  writeFileSync(join(dir, `${tree}.json`), JSON.stringify({ tree, tip: tree, head: null, testedAt: "2026-01-01T00:00:00.000Z" }));
}

test("the default shape gate is the local mirror's health step, strict, over the merge-base with VERIFY_HEAD pinned to the staging branch", async () => {
  assert.deepEqual(defaultShapeGate().argv, ["bash", ".github/scripts/verify-local.sh", "--only", "health", "--strict"]);
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "gate-args.txt"), "");
    const mainBefore = h.rev("main");
    const gate = {
      argv: ["sh", "-c", "printf '%s %s' \"$VERIFY_BASE\" \"$VERIFY_HEAD\" > gate-args.txt"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { shapeGate: gate, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const [base, head] = readFileSync(join(h.dir, "gate-args.txt"), "utf8").trim().split(/\s+/);
    assert.equal(head, BRANCH, "VERIFY_HEAD is the staging branch name — the gate judges the branch, not the host HEAD");
    assert.equal(h.rev(head), h.rev(BRANCH), "and in this repo that name resolves to the branch tip");
    assert.equal(base, mainBefore, "VERIFY_BASE is the merge-base of the host branch and the staging branch");
  } finally {
    h.cleanup();
  }
});

test("the shape gate judges only the branch's own changes: over a moved main, the base is the merge-base, never main's new tip", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    writeFileSync(join(h.dir, "gate-args.txt"), "");
    const mainBefore = h.rev("main");
    const mbBefore = h.git(["merge-base", "main", BRANCH]).stdout.trim();
    const gate = {
      argv: ["sh", "-c", "printf '%s %s' \"$VERIFY_BASE\" \"$VERIFY_HEAD\" > gate-args.txt"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { shapeGate: gate, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase", "the fixture is the non-ff path — the boundary takes the rebase path first");
    assert.match(stderr, /testing the rebased tree/, "the shape gate runs before the rebase, on the branch's own changes only");
    const [base] = readFileSync(join(h.dir, "gate-args.txt"), "utf8").trim().split(/\s+/);
    assert.equal(base, mbBefore, "the base is the merge-base — main's intervening commits are not re-judged, so a multi-ticket invocation never re-judges landed tickets");
    assert.notEqual(base, mainBefore, "main's tip is not the base once main has moved under the branch");
  } finally {
    h.cleanup();
  }
});

test("a red shape gate refuses before the landing: kind shape, main untouched, the branch kept, the findings and the re-run command in the guide", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { shapeGate: redShapeGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "shape");
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), mainBefore, "host HEAD unchanged — nothing reached main");
    assert.equal(h.rev(BRANCH), tip, "the commits stay on the staging branch");
    assert.match(stderr, /commits are safe on the staging branch/);
    assert.match(stderr, /CRITICAL src\/hotspot\.mjs:12 fn_runsPostRefusal CCN 25/, "repowise's own finding lines reach the guide");
    assert.match(stderr, /introduces or worsens a code-shape finding at high severity or above/);
    assert.match(stderr, /VERIFY_BASE=\$\(git merge-base main afk\/staging\) VERIFY_HEAD=afk\/staging bash \.github\/scripts\/verify-local\.sh --only health --strict/, "the exact re-run command — the strict form");
    assert.match(stderr, /Fix the finding in the change and commit to afk\/staging/);
    assert.match(r.detail, /CRITICAL src\/hotspot\.mjs:12/, "the captured output is the refusal detail the merge-blocked bug carries");
  } finally {
    h.cleanup();
  }
});

test("a green shape gate lands: no shape line, the ordinary landing output", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const { r, stderr } = await runSync(h, { shapeGate: greenShapeGate, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), tip);
    assert.doesNotMatch(stderr, /shape gate/, "a green gate is silent — the landing line alone");
  } finally {
    h.cleanup();
  }
});

test("no repowise on the host: the strict gate refuses — the mirror's missing-tool FAIL is a shape refusal, never a relayed skip (#543)", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const gate = {
      argv: ["sh", "-c", "echo '== health'; echo '   FAIL health — the step cannot run here: install repowise: uv tool install repowise'; exit 1"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { shapeGate: gate, suiteGate: greenGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "shape", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed — a missing tool never green-lights the gate");
    assert.equal(h.rev(BRANCH), tip, "the commits stay on the staging branch");
    assert.match(stderr, /FAIL health — the step cannot run here/, "verify-local's strict FAIL line reaches the guide");
    assert.match(stderr, /install repowise/, "the install hint rides the captured output");
    assert.match(stderr, /--only health --strict/, "the re-run command is the strict form the boundary now runs");
  } finally {
    h.cleanup();
  }
});

test("a skip line with a zero exit refuses the shape gate — a did-not-run outcome is a failure at a gate, never a pass (#543)", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { shapeGate: skipShapeGate, suiteGate: greenGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "shape", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed on a did-not-run gate");
    assert.equal(h.rev(BRANCH), tip, "the commits stay on the staging branch");
    assert.match(stderr, /did-not-run outcome is a failure at a gate, never a pass/, "the rule names itself in the guide");
    assert.match(stderr, /SKIP health/, "the skip line that triggered the refusal is quoted");
    assert.doesNotMatch(stderr, /landing proceeds/, "the old relay's proceeds line is gone");
  } finally {
    h.cleanup();
  }
});

test("#651 a staging diff touching a human-only image path refuses at the boundary: kind capability, the path and the ruling named, zero refs moved", async () => {
  const h = fixture();
  try {
    const mainTip = h.rev("main");
    h.git(["checkout", "-q", "-B", BRANCH]);
    h.sh(`mkdir -p ${dirname(GOLDEN_PIN)}`);
    writeFileSync(join(h.dir, GOLDEN_PIN), "// a session's rewrite of a pin that freezes the image templates\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "#651: rewrite the image golden"]);
    const stagingTip = h.rev(BRANCH);
    h.git(["checkout", "-q", "main"]);
    const { r, stderr } = await Promise.resolve((process.env.AFK_HUMAN_ONLY = "1")).then(() => runSync(h)).finally(() => delete process.env.AFK_HUMAN_ONLY);
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), mainTip, "main must not move");
    assert.equal(h.rev(BRANCH), stagingTip, "the staging branch keeps the commits");
    assert.match(stderr, /human-only image path set \(the image is human-authored\)/);
    assert.match(stderr, pinRegex(GOLDEN_PIN), "the touched path is named");
    assert.match(stderr, /ready-for-human/, "capability routes ready-for-human (#570) — the repair is the human's, never a session's");
    assert.match(stderr, /Dockerfile\*\.tpl and bin\/lib\/imagebuild\.sh/, "the captured output cites the ruling");
    assert.match(stderr, /human-only-paths\.json/, "the captured output names the declared set");
  } finally {
    h.cleanup();
  }
});

test("#651 the same landing with no human-only path in its diff passes the default image-ownership gate", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
  } finally {
    h.cleanup();
  }
});

test("#654 a landing whose changed lines are all covered by the tree's own capture lands — the boundary prints one judged line", async () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", BRANCH]);
    writeFileSync(join(h.dir, "mod.mjs"), "export const a = 1;\n");
    h.git(["add", "mod.mjs"]);
    h.git(["commit", "-q", "-m", "agent work"]);
    const tip = h.git(["rev-parse", "HEAD"]).stdout.trim();
    h.git(["checkout", "-q", "main"]);
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.match(stderr, /judged the landing's changed-line coverage/, `stderr: ${stderr}`);
    assert.equal(h.rev("main"), tip, "main fast-forwarded to the branch tip");
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "logs", "coverage-capture", `${tree}.json`), "utf8"));
    assert.equal(rec.tree, tree, "the capture is keyed by the judged tree oid — the coverage gate can never score another tree's capture");
    assert.match(rec.testedAt, /^\d{4}-\d{2}-\d{2}T/, "the capture record is timestamped");
  } finally {
    h.cleanup();
  }
});

test("#654 a landing with no coverage basis refuses at the boundary — measured-only, kind coverage, routed ready-for-agent, zero refs moved", async () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", BRANCH]);
    writeFileSync(join(h.dir, "mod.mjs"), "export const a = 1;\n");
    h.git(["add", "mod.mjs"]);
    h.git(["commit", "-q", "-m", "agent work"]);
    const tip = h.git(["rev-parse", "HEAD"]).stdout.trim();
    h.git(["checkout", "-q", "main"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: noCaptureGate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "coverage");
    assert.match(stderr, /measured-only/);
    assert.match(stderr, /refuses, never passes/);
    assert.equal(mergeBlockedLabel(r.kind), "ready-for-agent", "a coverage refusal routes the tree back to the agent, not to a human");
    assert.equal(h.rev("main"), mainBefore, "main was never touched");
    assert.equal(h.rev(BRANCH), tip, "the staging branch kept every commit");
  } finally {
    h.cleanup();
  }
});

test("#654 a planted uncovered changed line refuses at the boundary, naming the scorer's path:line against the judged tree", async () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-B", BRANCH]);
    writeFileSync(join(h.dir, "mod.mjs"), "export const a = 1;\nexport function never(n) {\n  return n;\n}\n");
    h.git(["add", "mod.mjs"]);
    h.git(["commit", "-q", "-m", "agent work"]);
    h.git(["checkout", "-q", "main"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: darkGate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "coverage");
    assert.match(stderr, /mod\.mjs:1/, "the scorer's uncovered path:line list reaches the boundary's relay");
    assert.match(stderr, /mod\.mjs:2/);
    assert.doesNotMatch(stderr, /mod\.mjs:4/, "blank and brace-only lines are never candidates");
    assert.equal(h.rev("main"), mainBefore, "main was never touched");
  } finally {
    h.cleanup();
  }
});

test("#654 a coverage refusal is never silent: the run-end report tells the human where the capture and verdict logs live", async () => {
  const h = fixture();
  try {
    h.commitOn("mod.mjs");
    const { r, stderr } = await runSync(h, { suiteGate: noCaptureGate });
    assert.equal(r.outcome, "refused");
    assert.match(stderr, /\.sandcastle\/logs\/coverage-capture/, "the refusal names the capture path");
    assert.match(stderr, /judged tree/, "the refusal names the tree oid it scored");
  } finally {
    h.cleanup();
  }
});

test("#654 a capture step that fails is a refusal at the suite gate — no whole-tree pass is recorded", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: { ...greenGate, captureArgv: ["false"] } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /coverage capture \(the suite run under NODE_V8_COVERAGE \(failed\)\) did not produce a usable basis/);
    assert.match(stderr, /no capture, no landing, so the whole-tree pass is not recorded/);
    assert.equal(existsSync(join(h.dir, ".sandcastle", "last-suite-pass.json")), false, "a capture failure records no pass");
    assert.equal(h.rev("main"), mainBefore, "main was never touched");
  } finally {
    h.cleanup();
  }
});

test("#654 an lcov conversion that fails is a refusal — the capture never becomes the gate's basis", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { suiteGate: { ...greenGate, convertArgv: ["false"] } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /the lcov conversion \(node harness\/lib\/v8tolcov\.mjs\)\) did not produce a usable basis/);
    assert.match(r.detail, /the lcov conversion failed/, "the capture's why rides the refusal detail");
  } finally {
    h.cleanup();
  }
});

test("#696 a converter that refuses the record (exit 4) is a capture refusal, not a suite one — the hole is in the capture, not the code", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, {
      suiteGate: { ...greenGate, convertArgv: ["sh", "-c", "printf 'capture-defective: x\\n' >&2; exit 4"] },
    });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capture", "the refusal is classified capture, so the queue never spends a session repairing it");
    assert.match(r.detail, /the lcov conversion refused the record as defective/);
    assert.match(stderr, /defective rather than merely failed/);
    assert.match(stderr, /a module that ran cannot be uncovered/);
    assert.equal(existsSync(join(h.dir, ".sandcastle", "last-suite-pass.json")), false, "a defective capture records no pass");
    assert.equal(h.rev("main"), mainBefore);
  } finally {
    h.cleanup();
  }
});

test("#654 a capture that exits 0 but writes no lcov is a refusal, never a silent pass", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { suiteGate: { ...greenGate, captureArgv: ["true"], convertArgv: [] } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /the lcov conversion \(node harness\/lib\/v8tolcov\.mjs\)\) did not produce a usable basis/);
    assert.match(r.detail, /exited 0 but wrote no coverage\/js-lcov\.info/, "the produced-check's why rides the refusal detail");
  } finally {
    h.cleanup();
  }
});

test("#654 a capture basis that cannot be recorded is a refusal — the gate fails closed on its own plumbing", async () => {
  const h = fixture();
  try {
    h.commitOn();
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "logs", "coverage-capture"), "a file where the capture directory must go\n");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /recording the capture/);
  } finally {
    h.cleanup();
  }
});

test("#654 a misconfigured coverage gate refuses fail-closed, and the coverageGate option overrides the registry default", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, coverageGate: {} });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "coverage");
    assert.match(stderr, /the coverage gate is misconfigured \(no time bound\)/);
    assert.match(stderr, /fail closed/);
  } finally {
    h.cleanup();
  }
});

test("#654 a scorer that cannot run is a runner refusal, never a skip", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const tree = h.git(["rev-parse", "HEAD^{tree}"]).stdout.trim();
    plantCapture(h, tree);
    const chunks = [];
    const refusal = await runCoverageGate({ root: h.dir, tree, gateKeys: { tip: "t", head: "not-a-ref", tree }, gate: { timeoutSecs: 5 }, out: { write: (s) => chunks.push(s) } });
    assert.equal(refusal.kind, "coverage");
    assert.match(refusal.repair, /did not produce a usable verdict/);
    assert.match(refusal.detail, /produced no verdict/);
    assert.ok(!chunks.join("").includes("judged the landing's changed-line coverage"), "no judged line is printed for a runner refusal");
  } finally {
    h.cleanup();
  }
});

test("#654 an unresolvable base refuses before any scoring — the gate never scores a diff it cannot name", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const tree = h.git(["rev-parse", "HEAD^{tree}"]).stdout.trim();
    plantCapture(h, tree);
    renameSync(join(h.dir, ".git"), join(h.dir, ".git-away"));
    try {
      const refusal = await runCoverageGate({ root: h.dir, tree, gateKeys: null, gate: { timeoutSecs: 5 }, out: { write: () => {} } });
      assert.equal(refusal.kind, "coverage");
      assert.match(refusal.repair, /the base to diff the landing against does not resolve/);
    } finally {
      renameSync(join(h.dir, ".git-away"), join(h.dir, ".git"));
    }
  } finally {
    h.cleanup();
  }
});

test("#654 the capture directory keeps the four newest captures plus the judged tree's", () => {
  const dir = mkdtempSync(join(tmpdir(), "covprune-"));
  try {
    const keepTree = "k".repeat(40);
    for (let i = 0; i < 7; i++) {
      const f = join(dir, `${String(i).padStart(40, "0")}.info`);
      writeFileSync(f, "");
      utimesSync(f, new Date(2026, 0, 1, 0, 0, i), new Date(2026, 0, 1, 0, 0, i));
    }
    const kept = join(dir, `${keepTree}.info`);
    writeFileSync(kept, "");
    pruneCoverageCapturesBestEffort(dir, keepTree);
    const left = readdirSync(dir).filter((f) => f.endsWith(".info")).sort();
    assert.equal(left.length, 4, `the four newest survive: ${left.join(", ")}`);
    assert.ok(left.includes(`${keepTree}.info`), "the judged tree's capture always survives");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#654 pruning is best-effort: an unreadable capture directory is left alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "covprune2-"));
  try {
    const blocker = join(dir, "not-a-dir");
    writeFileSync(blocker, "x");
    assert.doesNotThrow(() => pruneCoverageCapturesBestEffort(blocker, "k"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#654 the verdict reader returns null on a missing or corrupt verdict file", () => {
  const dir = mkdtempSync(join(tmpdir(), "covread-"));
  try {
    assert.equal(tryReadJsonFile(join(dir, "absent.json")), null);
    writeFileSync(join(dir, "bad.json"), "{not json");
    assert.equal(tryReadJsonFile(join(dir, "bad.json")), null);
    writeFileSync(join(dir, "ok.json"), '{"verdict":"pass"}');
    assert.deepEqual(tryReadJsonFile(join(dir, "ok.json")), { verdict: "pass" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#651 the image-ownership gate cannot decide without its inputs — a did-not-run is a refusal, never a skip", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, {
      imageOwnershipGate: { argv: ["node", "/nonexistent/humanonlygate.mjs", "check"], timeoutSecs: 5 },
    });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability");
    assert.match(stderr, /could not decide/);
    assert.match(stderr, /never a skip/);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
  } finally {
    h.cleanup();
  }
});

test("#651 an image-ownership gate that exits 0 without a checked verdict refuses — silence is not a pass", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { imageOwnershipGate: { argv: ["true"], timeoutSecs: 5 } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability");
    assert.match(stderr, /no checked verdict/);
  } finally {
    h.cleanup();
  }
});

test("the reconcile path runs the shape gate exactly once — before the ff attempt, never again inside the gated reconcile", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    writeFileSync(join(h.dir, "gate-count.txt"), "0");
    const gate = {
      argv: ["sh", "-c", "printf %s \"$(($(cat gate-count.txt) + 1))\" > gate-count.txt"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { shapeGate: gate, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase");
    assert.equal(readFileSync(join(h.dir, "gate-count.txt"), "utf8").trim(), "1", "one shape-gate run for a landing that crosses the ff attempt and the rebase");
  } finally {
    h.cleanup();
  }
});

test("a wedged shape gate is killed at the hard bound — a refusal, never a silent hang", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const gate = { argv: ["sleep", "30"], timeoutSecs: 2 };
    const t0 = Date.now();
    const { r, stderr } = await runSync(h, { shapeGate: gate });
    assert.ok(Date.now() - t0 < 20000, `the bound must actually fire (took ${Date.now() - t0}ms)`);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "shape");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /exceeded the hard 2s bound/);
  } finally {
    h.cleanup();
  }
});

test("a staging branch with nothing ahead of HEAD (up-to-date landing) never runs the shape gate — there is nothing to judge", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]);
    const { r, stderr } = await runSync(h, { shapeGate: redShapeGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.commits, 0);
    assert.doesNotMatch(stderr, /shape gate/, "no commits ahead — no gate run, so even a red gate cannot refuse an empty landing");
  } finally {
    h.cleanup();
  }
});

test("#263 RC-1 preflight refusal: the named repair reaches the parent's stderr exactly once (indented), never raw; e.stderr stays populated", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n");
    const { result, stderr } = runSyncInChild(h);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "preflight");
    assert.ok(result.detail.includes("uncommitted changes in this clone"), `detail: ${result.detail}`);
    assert.equal(countOf(stderr, /end-of-run sync refused/g), 1, `refusal header once, whole stderr:\n${stderr}`);
    assert.equal(countOf(stderr, /uncommitted changes in this clone/g), 1, `the repair appears once, whole stderr:\n${stderr}`);
    assert.match(stderr, /^ {4}uncommitted changes in this clone/m, "the one occurrence is the guide's indented relay");
    assert.doesNotMatch(stderr, /^uncommitted changes in this clone/m, "the raw child-stream dup at column 0 is the #263 leak — gone");
  } finally {
    h.cleanup();
  }
});

test("non-ff the boundary cannot reconcile (a true conflict): classified non-ff, git's real output shown, branch survives, no MERGE_HEAD", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("moved.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainTip = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "non-ff", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
    assert.equal(h.rev(BRANCH), tip, "the refused rebase leaves the branch at its pre-rebase tip — never a half-rebased state");
    assert.equal(h.rev("main"), mainTip, "main is untouched — the conflict refused before any merge");
    const mid = h.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    assert.notEqual(mid.status, 0, "no merge is left in progress after the refusal");
    assert.match(stderr, /conflict/, "the conflict reaches the guide");
    assert.match(stderr, /did not apply cleanly/, "the rebase's conflict reaches the guide before the fallback");
    assert.match(stderr, /falls back to the gated reconcile merge/, "one rebase attempt per boundary — the divergence is named");
    assert.match(stderr, /main moved during the run|merge by hand/);
    assert.match(stderr, /never force-merges/, "the boundary rebases its own branch — the ban is on rewriting main");
  } finally {
    h.cleanup();
  }
});


const greenGate = { gitVersion: "git version 2.39.5", bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 5 };
const noCaptureGate = { ...greenGate, captureArgv: [] };
const darkGate = { ...greenGate, captureArgv: ["node", "fake-capture.cjs", "--dark"] };

test("non-ff with a refusing gate (default npm ci in a fixture without a lockfile): the suite-gate cell refuses, npm's real output shown, branch survives", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
    assert.equal(h.rev("main"), mainBefore, "main untouched — no untested tree ever lands");
    assert.match(stderr, /dependency install for the whole-tree gate failed/);
    assert.match(stderr, /npm error/, "npm's real output reaches the guide");
    assert.match(stderr, /fail closed/);
  } finally {
    h.cleanup();
  }
});

test("#605 the rebase path (clean non-ff, suite green): the branch rebases onto main's frozen tip and main fast-forwards — no merge commit, mapping reported, branch deleted, worktree gone", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.kind, null);
    assert.equal(r.via, "rebase", "the clean non-ff lands via the gated rebase path");
    assert.equal(r.rebaseFrom, tip, "the mapping names the pre-rebase tip");
    assert.equal(r.deleted, true);
    assert.equal(h.rev(BRANCH), null, "the branch is deleted after the rebase lands (#162's ordering)");
    const head = h.rev("main");
    assert.notEqual(head, tip, "the landing is the rewritten tip, not the staging tip's sha");
    assert.notEqual(head, mainBefore, "main moved past its old tip");
    assert.equal(h.rev(`${head}^`), mainBefore, "the landed commit's parent is main's frozen tip — a fast-forward, not a merge commit");
    const parents = h.git(["rev-list", "--parents", "-1", "main"]).stdout.trim().split(/\s+/);
    assert.equal(parents.length, 2, "no merge commit — a rebase landing keeps the history linear");
    const subj = h.git(["log", "-1", "--format=%s", "main"]).stdout.trim();
    assert.doesNotMatch(subj, /^Reconcile afk\/staging into main/, "no reconcile commit is created on the rebase path");
    const tree = h.git(["ls-tree", "--name-only", "main"]).stdout;
    assert.match(tree, /f-\d/, "the staging side's file is in the landed tree");
    assert.match(tree, /moved\.txt/, "main's own move is in the landed tree");
    assert.match(stderr, /rebased onto main's tip and landed by fast-forward/);
    assert.match(stderr, new RegExp(`pre-rebase tip ${tip.slice(0, 12)} → landed ${head.slice(0, 12)}`), "the pre-rebase tip → landed tip mapping is reported verbatim");
    assert.doesNotMatch(stderr, /gated non-ff reconcile merge/, "the reconcile fallback never ran");
    const wt = h.git(["worktree", "list"]).stdout;
    assert.equal(wt.trim().split("\n").length, 1, `only the main worktree remains: ${wt}`);
    const tmp = h.sh("ls -A tmp 2>/dev/null | wc -l");
    assert.equal(tmp.stdout.trim(), "0", "the rebase worktree is removed");
  } finally {
    h.cleanup();
  }
});

test("#605 the reconcile fallback still lands a merge commit when the rebase is forced to fail — the gate runs on the merged tree only", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`], timeoutSecs: 5 };
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then echo "rebase: simulated lost race" >&2; exit 1; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, gate, failLine);
    assert.equal(result.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(result.via, "reconcile", "a rebase that does not apply cleanly falls back to the gated reconcile merge");
    assert.match(stderr, /falls back to the gated reconcile merge/);
    const head = h.rev("main");
    const parents = h.git(["rev-list", "--parents", "-1", "main"]).stdout.trim().split(/\s+/);
    assert.equal(parents.length, 3, "the fallback lands a true merge commit");
    const subj = h.git(["log", "-1", "--format=%s", "main"]).stdout.trim();
    assert.match(subj, /^Reconcile afk\/staging into main/, "the human reconcile's subject shape");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, "the rebase path never ran a gate — the whole-tree gate judged the merged tree only");
    assert.equal(marks[0], h.git(["rev-parse", "main^{tree}"]).stdout.trim(), "the tested tree is the merged tree");
  } finally {
    h.cleanup();
  }
});

test("#572 a refused gate keeps its whole captured log, names the reds on the refusal header, and preserves every domain's own TAP", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const early = "not ok 1 - the first failure assertion text";
    const domainTap = "not ok 3 - the assertion text that only the domain log carries";
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: [
        "sh",
        "-c",
        `mkdir -p .sandcastle/logs && echo "${domainTap}" > .sandcastle/logs/verify-local-X.host-0.log && echo "${early}"; for i in $(seq 2 61); do echo "ok $i - later test"; done; echo "# fail 61"; exit 1`,
      ],
      timeoutSecs: 20,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite");
    const named = stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+\.log)/);
    assert.ok(named, `the guide names the kept log: ${stderr}`);
    assert.match(
      stderr,
      /^==> The AFK run's sync refused on 1 red: "the first failure assertion text"$/m,
      `the refusal header names the red test from the whole capture, not just its tail: ${stderr}`,
    );
    const kept = readFileSync(join(h.dir, ".sandcastle", "logs", named[1]), "utf8");
    assert.ok(kept.includes(early), "the kept file carries the whole captured gate output, first failure included");
    assert.match(kept, /# fail 61/, "and its end");
    const domains = stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+\.domains)\//);
    assert.ok(domains, `the guide names the kept domain-log directory: ${stderr}`);
    const tap = readFileSync(join(h.dir, ".sandcastle", "logs", domains[1], "verify-local-X.host-0.log"), "utf8");
    assert.equal(tap.trim(), domainTap, "the failing domain's own TAP survives the throwaway worktree's removal");
  } finally {
    h.cleanup();
  }
});

test("#267 gated reconcile (suite red): refuses without landing; the captured suite output reaches the guide", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", "echo suite-explosion >&2; exit 3"], timeoutSecs: 10 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "no untested tree ever lands — main is untouched");
    assert.ok(h.rev(BRANCH), "the staging branch survives");
    assert.match(stderr, /the whole-tree gate's verify run \(CI=true npm run verify -- --all --strict\) failed/);
    assert.match(stderr, /no unverified tree ever lands/);
    assert.match(stderr, /suite-explosion/, "the captured suite output reaches the guide");
    assert.match(stderr, /repair session/);
  } finally {
    h.cleanup();
  }
});

test("#267 gated reconcile (hard bound): a wedged suite is killed at the timeout — a refusal, never a silent skip", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sleep", "30"], timeoutSecs: 2 };
    const t0 = Date.now();
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    const took = Date.now() - t0;
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.ok(took < 20000, `the bound must actually fire (took ${took}ms)`);
    assert.match(stderr, /exceeded the hard 2s bound/);
    assert.match(stderr, /AFK_TEST_TIMEOUT_SECS/);
    assert.ok(h.rev(BRANCH), "the staging branch survives the timeout refusal");
  } finally {
    h.cleanup();
  }
});

test("#267 gated reconcile (capability): an old git degrades to the plain refusal, naming the missing capability", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.30.1", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore);
    assert.match(stderr, /git 2\.38\+ \(merge-tree --write-tree\)/);
    assert.match(stderr, /2\.30\.1/);
  } finally {
    h.cleanup();
  }
});

test("#559 a fast-forward publish whose bash is 3.2 refuses as capability — a host short a tool, not a red suite", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", bashVersion: "3.2.57", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.equal(mergeBlockedLabel(r.kind), "ready-for-human", "a host missing its toolchain is a human's repair");
    assert.match(stderr, /bash 4\.2\+/);
    assert.match(stderr, /brew install bash/);
    assert.match(stderr, /3\.2\.57/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.ok(h.rev(BRANCH), "the staging branch survives the capability refusal");
  } finally {
    h.cleanup();
  }
});

test("#559 the non-fast-forward path meets the same bash check — one gateWholeTree serves both publishes", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", bashVersion: "3.2.57", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.match(stderr, /brew install bash/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.ok(h.rev(BRANCH), "the staging branch survives the capability refusal");
  } finally {
    h.cleanup();
  }
});

test("#570 a whole-tree gate that cannot run on this host refuses as capability — the tree is not at fault, so no session and no repair commit is bought", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", "printf '%s\\n' '   FAIL workflows — the step cannot run here: install actionlint: brew install actionlint' >&2; exit 1"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability", `the verifier's FAIL host-tool line names a toolchain gap, not a red tree:\n${stderr}`);
    assert.equal(mergeBlockedLabel(r.kind), "ready-for-human", "a host short a tool is a human's repair");
    assert.match(stderr, /install actionlint/, "the install line is relayed verbatim");
    assert.match(stderr, /not the tree/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.ok(h.rev(BRANCH), "the staging branch survives");
  } finally {
    h.cleanup();
  }
});

test("#570 an ordinary red gate stays kind suite — an install line quoted inside failure prose is not a host gap", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", "printf '%s\\n' 'not ok 4 - the workflow lint fixture' '#   see: install actionlint: brew install actionlint — then re-run' >&2; exit 1"],
      timeoutSecs: 5,
    };
    const { r } = await runSync(h, { suiteGate: gate });
    assert.equal(r.kind, "suite", "only the verifier's anchored FAIL line classifies as capability");
    assert.equal(mergeBlockedLabel(r.kind), "ready-for-agent");
  } finally {
    h.cleanup();
  }
});

test("#267 gated reconcile (hook failure): a failing pre-merge-commit hook aborts the merge — no MERGE_HEAD, the gate is never bypassed", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    h.sh("mkdir -p .githooks && printf '#!/bin/sh\necho gitleaks: simulated secret finding >&2\nexit 1\n' > .githooks/pre-merge-commit && chmod +x .githooks/pre-merge-commit");
    h.git(["config", "core.hooksPath", ".githooks"]);
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then exit 1; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, syncedSuiteGate, failLine);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "hook", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "the merge was aborted — main is untouched");
    assert.ok(h.rev(BRANCH), "the staging branch survives");
    const mid = h.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    assert.notEqual(mid.status, 0, "the abort removed MERGE_HEAD");
    assert.match(stderr, /refused after it started/);
    assert.match(stderr, /gitleaks: simulated secret finding/, "the hook's own output reaches the guide");
    assert.match(stderr, /Never bypass the gate \(--no-verify\)/);
  } finally {
    h.cleanup();
  }
});

test("#263 RC-1 non-ff refusal (conflict cell, child process): the refusal reaches the parent's stderr exactly once (indented), never raw; the classification still works", async () => {
  const h = fixture();
  try {
    h.commitOn("moved.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const { result, stderr } = runSyncInChild(h, `suiteGate: { gitVersion: "git version 2.39.5", bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], timeoutSecs: 5 }`);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "non-ff", "the classification proves the merge-tree pre-check stayed captured");
    assert.equal(countOf(stderr, /merge-tree reported a conflict/g), 1, `the refusal once, whole stderr:\n${stderr}`);
    assert.match(stderr, /^ {4}merge-tree reported a conflict/m, "the one occurrence is the guide's indented relay");
    assert.doesNotMatch(stderr, /^merge-tree reported/m, "the raw child-stream dup at column 0 is the #263 leak — gone");
  } finally {
    h.cleanup();
  }
});


test("catch-reconcile: a rejected run's commits sync by the same path and the branch is NEVER deleted", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn();
    const { r, stderr } = await runSync(h, { deleteOnSuccess: false, base, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.deleted, false, "the catch path must never delete the branch — even on success");
    assert.equal(h.rev("main"), tip, "the commits landed on main");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives for inspection");
    assert.match(stderr, /staging branch KEPT/);
  } finally {
    h.cleanup();
  }
});

test("catch path over a moved main (rejected run, non-ff): the gated rebase lands and the branch is NEVER deleted", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { deleteOnSuccess: false, base, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase", "main moved during the run, so the landing went through the gated rebase");
    assert.equal(r.deleted, false, "the catch path must never delete the branch — even on a rebase landing");
    assert.notEqual(h.rev(BRANCH), tip, "the branch moved to the rebased tip");
    assert.equal(h.rev(`${h.rev(BRANCH)}^`), mainBefore, "the moved branch points at the rebased tip — built on main's frozen tip");
    assert.equal(h.rev("main"), h.rev(BRANCH), "main fast-forwarded to the rebased tip");
    assert.notEqual(h.rev("main"), mainBefore, "main moved past its old tip");
    assert.match(stderr, /rebased onto main's tip and landed by fast-forward/);
    assert.match(stderr, /staging branch KEPT \(catch path — inspect before deleting\)/);
  } finally {
    h.cleanup();
  }
});

test("catch path with nothing ahead of the pinned base: nothing to reconcile, branch untouched", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]);
    const { r } = await runSync(h, { deleteOnSuccess: false, base });
    assert.equal(r.outcome, "nothing-to-sync", "the run rejected before committing — nothing to reconcile");
    assert.ok(h.rev(BRANCH), "the branch survives");
  } finally {
    h.cleanup();
  }
});

test("catch path with no branch at all (run rejected before any commit): nothing to reconcile", async () => {
  const h = fixture();
  try {
    const { r } = await runSync(h, { deleteOnSuccess: false, base: h.rev("main") });
    assert.equal(r.outcome, "nothing-to-sync");
  } finally {
    h.cleanup();
  }
});

test("catch path without a pinned base (direct main.mts invocation): falls back to HEAD", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const { r } = await runSync(h, { deleteOnSuccess: false, base: "", suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderrOf(r)}`);
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), tip);
  } finally {
    h.cleanup();
  }
});
const stderrOf = (r) => r.detail ?? "";


test("classifyMergeFailure: recognizes only the fast-forward refusal — everything else is unknown", () => {
  assert.equal(classifyMergeFailure("fatal: Not possible to fast-forward, aborting."), "non-ff");
  assert.equal(classifyMergeFailure("error: The following untracked working tree files would be overwritten by merge"), "unknown");
  assert.equal(classifyMergeFailure(""), "unknown");
});

test("the non-ff repair speaks the guide's vocabulary: both log ranges named, merge by hand, no auto-repair", () => {
  const line = nonFfRepair("main");
  assert.match(line, /git log --oneline main\.\.afk\/staging/);
  assert.match(line, /git log --oneline afk\/staging\.\.main/);
  assert.match(line, /merge by hand/);
  assert.match(line, /never force-merges/, "the boundary's own rebase is sanctioned — the ban is on force-merges and on rewriting main");
  assert.doesNotMatch(line, /never rebases/);
});

test("printRefusal: a merge failure carries git's real captured output — never swallowed", () => {
  const c = collector();
  printRefusal({
    branch: BRANCH,
    hostBranch: "main",
    repair: nonFfRepair("main"),
    mergeErr: "fatal: Not possible to fast-forward, aborting.",
    out: c.stream,
  });
  const text = c.text();
  assert.match(text, /Not possible to fast-forward/);
  assert.match(text, /commits are safe on the staging branch/);
  assert.match(text, /git merge --ff-only afk\/staging/);
});


test("main.mts wiring (#260): the queue loop is wired; the staging branch + sync live in afkqueue", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  const queueSrc = queueSource() + "\n" + readFileSync(OUTCOME_MJS, "utf8");
  assert.match(src, /queueResult = await runQueue\(\{/, "main.mts must hand the loop over to afkqueue.mjs");
  assert.match(src, /process\.exit\(queueResult\.exitCode\);/, "main.mts must exit with runQueue's exit code");
  assert.match(queueSrc, /branchStrategy: \{ type: "branch", branch: STAGING_BRANCH \}/, "sandcastle must commit onto afk/staging in its worktree, never merge-to-head");
  assert.doesNotMatch(src + "\n" + queueSrc, /merge-to-head/, "the upstream merge-to-head strategy must be gone (#1053's SyncError wall)");
  assert.match(queueSrc, /from "\.\/afksync\.mjs"/, "afkqueue.mjs must import the runner sync module (the boundary moved inside the loop)");
  assert.match(queueSrc, /deleteOnSuccess: true/, "the landed-boundary sync deletes the branch after the merge");
  assert.match(queueSrc, /deleteOnSuccess: false/, "the reconcile paths (rejected run / errored turn) never delete");
  assert.match(queueSrc, /AFK run rejected/, "run() rejections must be caught and surfaced (upstream #1048)");
});

test("afkqueue wiring: the errored-turn exit (#18) is deferred until after the sync", () => {
  const src = queueSource(["afkq-settings.mjs", "afkq-guards.mjs", "afkq-runaction.mjs"]); const outSrc = readFileSync(OUTCOME_MJS, "utf8");
  const guardAt = src.indexOf("async function finalTurnError(");
  const turnErrAt = src.indexOf("if (turnError) {");
  const routeAt = src.indexOf('return { next: "failed", stopReason: "errored final turn"', turnErrAt);
  const failedFnAt = outSrc.indexOf("async function landFailedSessionWork(");
  const syncAt = outSrc.indexOf("await endOfRunSync({ ...syncArgs, deleteOnSuccess: false });", failedFnAt);
  const loopAt = src.indexOf("await failedSessionOutcome({");
  assert.ok(
    guardAt > -1 && turnErrAt > -1 && routeAt > -1 && failedFnAt > -1 && syncAt > -1 && loopAt > -1,
    "the #18 detection, the errored-turn branch, its deferred-sync route and the shared no-delete sync must all exist",
  );
  assert.ok(turnErrAt < routeAt, "the errored-turn branch routes into the deferred-sync decision");
  assert.ok(failedFnAt < syncAt, "the no-delete sync lives in the shared failed-session decision, which runs after the guard");
  assert.ok(loopAt > guardAt, "the loop hands a failed session to the shared decision instead of exiting inline");
  assert.match(
    outSrc.slice(failedFnAt, failedFnAt + 700),
    /if \(mode !== "ticket"\) state\.repairFailures\+\+;/,
    "the cleanup still counts a failed repair attempt when its own sync refuses",
  );
  assert.doesNotMatch(src, /stopReason === "error"\)\s*\{\s*\n\s*console\.error[^\n]+\n\s*process\.exit/, "the guard must not exit inside the detection loop anymore");
});

test("main.mts wiring: the launch guard (#189) still runs before the queue loop", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  const guardAt = src.indexOf("await startupGuard(");
  const runAt = src.indexOf("queueResult = await runQueue({");
  assert.ok(guardAt > -1 && runAt > -1 && guardAt < runAt, "the #189 guard (shared preflight + single-flight lock) must run BEFORE the queue loop");
});

test("launcher wiring: the pinned base is exported to the child (tpl and committed launcher in lockstep)", () => {
  for (const f of [AFK_TPL, AFK_SH]) {
    const src = readFileSync(f, "utf8");
    const pinAt = src.indexOf("afkreport_pin_base");
    const expAt = src.indexOf("export AFKREPORT_BASE");
    assert.ok(pinAt > -1, `${f}: the #181 pin must exist`);
    assert.ok(expAt > pinAt, `${f}: AFKREPORT_BASE must be exported AFTER it is pinned — the runner's catch path reconciles against the launch-time pin, not a recomputed one`);
  }
});

test("#483 boundary: a staging branch equal to HEAD with deleteOnSuccess=false is nothing-to-sync (the count gate), not an up-to-date landing", async () => {
  const h = fixture();
  try {
    h.git(["branch", BRANCH]);
    const { r, stderr } = await runSync(h, { deleteOnSuccess: false });
    assert.equal(r.outcome, "nothing-to-sync");
    assert.notEqual(h.rev(BRANCH), null, "the branch survives — nothing was landed");
    assert.doesNotMatch(stderr, /fast-forwarded|deleted|KEPT/);
  } finally {
    h.cleanup();
  }
});

test("#483 boundary: a non-empty AFKREPORT_BASE with an empty base..branch range gates the sync even when HEAD..branch is not empty", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const prev = process.env.AFKREPORT_BASE;
    process.env.AFKREPORT_BASE = BRANCH;
    try {
      const { r } = await runSync(h, { deleteOnSuccess: false });
      assert.equal(r.outcome, "nothing-to-sync", "base..branch is empty even though HEAD..branch carries the strand");
    } finally {
      if (prev === undefined) delete process.env.AFKREPORT_BASE;
      else process.env.AFKREPORT_BASE = prev;
    }
    assert.equal(h.rev(BRANCH), tip, "the branch and its commits are untouched");
  } finally {
    h.cleanup();
  }
});

test("#483 land: a staging branch checked out in a second worktree refuses deletion — the landing is kept with a WARNING", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const wt = mkdtempSync(join(tmpdir(), "afksync-wt-483-"));
    const add = h.git(["worktree", "add", wt, BRANCH]);
    assert.equal(add.status, 0, add.stderr);
    try {
      const { r, stderr } = await runSync(h, { suiteGate: greenGate });
      assert.equal(r.outcome, "synced");
      assert.equal(r.deleted, false);
      assert.match(stderr, /WARNING: the merge landed but deleting afk\/staging failed/);
      assert.match(stderr, /staging branch KEPT/);
      assert.notEqual(h.rev(BRANCH), null);
    } finally {
      h.git(["worktree", "remove", "--force", wt]);
    }
  } finally {
    h.cleanup();
  }
});

test("#483 reconcileSubject: non-ticket subjects and duplicate ticket numbers are skipped; a ticket-free range falls back to the count", () => {
  const h = fixture();
  try {
    const mk = (subject) => {
      h.git(["checkout", "-q", "-B", BRANCH]);
      writeFileSync(join(h.dir, `f-${Math.random().toString(36).slice(2, 8)}.txt`), "work\n");
      h.git(["add", "-A"]);
      h.git(["commit", "-q", "-m", subject]);
    };
    mk("#481: first ticket work");
    mk("chore: not a ticket");
    mk("#481: more on the same ticket");
    mk("#482: second ticket work");
    h.git(["checkout", "-q", "main"]);
    assert.equal(
      reconcileSubject(h.dir, BRANCH, "main", 4),
      "Reconcile afk/staging into main: #481 first ticket work, #482 second ticket work",
      "the duplicate #481 and the non-ticket subject are skipped",
    );
    assert.equal(reconcileSubject(h.dir, "main", "main", 0), "Reconcile main into main (0 commits)");
  } finally {
    h.cleanup();
  }
});

test("#483 reconcileSubject: the ticket list is truncated with an ellipsis past 240 characters", () => {
  const h = fixture();
  try {
    const mk = (subject) => {
      h.git(["checkout", "-q", "-B", BRANCH]);
      writeFileSync(join(h.dir, `f-${Math.random().toString(36).slice(2, 8)}.txt`), "work\n");
      h.git(["add", "-A"]);
      h.git(["commit", "-q", "-m", subject]);
    };
    mk(`#481: ${"x".repeat(120)}`);
    mk(`#482: ${"y".repeat(120)}`);
    h.git(["checkout", "-q", "main"]);
    assert.equal(
      reconcileSubject(h.dir, BRANCH, "main", 2),
      `Reconcile afk/staging into main: #481 ${"x".repeat(120)} …`,
      "the second ticket would push the subject past 240 characters and is dropped",
    );
  } finally {
    h.cleanup();
  }
});

test("#483 land: a throwing post-merge closure never fails the sync — it warns with the landing intact", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { onLanded: async () => { throw new Error("closure exploded"); }, suiteGate: greenGate });
    assert.equal(r.outcome, "synced");
    assert.match(stderr, /WARNING: the post-merge closure step threw \(closure exploded\) — the merge has landed/);
    assert.match(stderr, /staging branch deleted/);
  } finally {
    h.cleanup();
  }
});

const PROBE_GREEN_TRANSCRIPT = [
  "== deps", "   PASS deps",
  "== comments", "   PASS comments",
  "== secrets", "   PASS secrets",
  "== workflows", "   PASS workflows",
  "== health", "   PASS health",
  "== complexity", "   PASS complexity",
  "== suite", "   PASS suite",
  "contract group: PASS — 10 cross-domain pins",
].join("\n");
const greenProbeSandbox = async () => ({
  exec: async (command, { onLine } = {}) => {
    if (onLine) for (const line of PROBE_GREEN_TRANSCRIPT.split("\n")) onLine(line);
    return { stdout: "", stderr: "", exitCode: 0 };
  },
  close: async () => ({}),
});

const syncedSuiteGate = { gitVersion: "git version 2.39.5", bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };

const REAL_GIT = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();

function runSyncInChildWithGitShim(h, gate, failLine, deepGate = null) {
  const shimDir = join(h.dir, "shim-bin");
  mkdirSync(shimDir, { recursive: true });
  writeFileSync(join(shimDir, "git"), `#!/bin/sh\n${failLine}\nexec '${REAL_GIT}' "$@"\n`);
  chmodSync(join(shimDir, "git"), 0o755);
  const f = join(h.dir, "sync-child.mjs");
  writeFileSync(f, `import { endOfRunSync } from ${JSON.stringify(resolve(import.meta.dirname, "..", "src", "afksync.mjs"))};
const r = await endOfRunSync({ repoRoot: process.argv[2], shapeGate: { argv: ["true"], timeoutSecs: 5 }, suiteGate: JSON.parse(process.argv[3])${deepGate ? ", deepGate: JSON.parse(process.argv[4])" : ""} });
process.stdout.write(JSON.stringify(r));
`);
  const gated = { bashVersion: "5.2.15", ...gate };
  if (gated.captureArgv === undefined) gated.captureArgv = ["node", "fake-capture.cjs"];
  const r = spawnSync(process.execPath, [f, h.dir, JSON.stringify(gated), ...(deepGate ? [JSON.stringify(deepGate)] : [])], {
    cwd: h.dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${shimDir}:${process.env.PATH}` },
  });
  rmSync(f, { force: true });
  rmSync(shimDir, { recursive: true, force: true });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  return { result: JSON.parse(r.stdout), stderr: r.stderr };
}

function movedMainFixture() {
  const h = fixture();
  h.commitOn();
  writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
  h.git(["add", "moved.txt"]);
  h.git(["commit", "-q", "-m", "human commit mid-run"]);
  return h;
}

function strandedFixture() {
  const h = fixture();
  h.commitOn("shared.txt");
  writeFileSync(join(h.dir, "shared.txt"), "main side\n");
  h.git(["add", "shared.txt"]);
  h.git(["commit", "-q", "-m", "human commit mid-run"]);
  return h;
}

test("#529 versionAtLeast: the minimum itself passes (the loop falls through to true) and an unparseable side refuses", () => {
  assert.equal(versionAtLeast("git version 2.38"), true, "every component equal exhausts the loop — the fall-through return is the exact-minimum branch");
  assert.equal(versionAtLeast("git version 2.38.0"), true);
  assert.equal(versionAtLeast("git version 2.37.9"), false);
  assert.equal(versionAtLeast("git version 2.39.5"), true);
  assert.equal(versionAtLeast("git version 2.99"), true);
  assert.equal(versionAtLeast("garbage"), false, "an unparseable version refuses");
  assert.equal(versionAtLeast("git version 2.39.5", "not-a-version"), false, "an unparseable minimum refuses");
  assert.equal(versionAtLeast(null), false);
  assert.equal(versionAtLeast(undefined), false);
});

test("#529 reconcile plumbing: a failed read-only merge pre-check (git merge-tree) refuses fail-closed before any merge", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then exit 1; fi
if [ "$1" = "merge-tree" ]; then echo "merge-tree: simulated plumbing failure" >&2; exit 128; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, syncedSuiteGate, failLine);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "plumbing", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /read-only merge pre-check \(git merge-tree\) failed/);
    assert.match(stderr, /merge-tree: simulated plumbing failure/);
    assert.match(stderr, /will not attempt a real merge without a clean pre-check \(fail closed\)/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcile plumbing: a failed commit-tree refuses fail-closed — the merged tree is never materialized", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then exit 1; fi
if [ "$1" = "commit-tree" ]; then echo "commit-tree: simulated plumbing failure" >&2; exit 128; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, syncedSuiteGate, failLine);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "plumbing", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /materializing the merged tree for the whole-tree gate \(git commit-tree\) failed/);
    assert.match(stderr, /commit-tree: simulated plumbing failure/);
    assert.match(stderr, /no merge was attempted/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcile plumbing: a failed worktree checkout refuses fail-closed — git's real output is the diagnosis", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const { result, stderr } = runSyncInChildWithGitShim(h, syncedSuiteGate, `if [ "$1" = "worktree" ] && [ "$2" = "add" ]; then echo "worktree add: simulated plumbing failure" >&2; exit 128; fi`);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "plumbing", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /checking out the publishable tree into a throwaway worktree failed/);
    assert.match(stderr, /worktree add: simulated plumbing failure/);
    assert.match(stderr, /no merge was attempted/);
  } finally {
    h.cleanup();
  }
});

test("#529 gated reconcile: a suite gate with no test command refuses fail-closed — no untested tree ever lands", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: [], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(r.detail, "suite gate misconfigured");
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /the whole-tree gate is misconfigured \(no test command\)/);
    assert.match(stderr, /fail closed: no untested tree ever lands/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcileFailedFf: a tree dirtied after the first preflight refuses at the re-check — the merge is never attempted dirty", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("base.txt");
    writeFileSync(join(h.dir, "base.txt"), "main side\n");
    h.git(["add", "base.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const dirtGate = { argv: ["sh", "-c", "printf 'dirt\\n' >> base.txt"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { shapeGate: dirtGate, suiteGate: syncedSuiteGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), mainBefore, "main untouched");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /uncommitted changes in this clone/);
    assert.match(stderr, /commits are safe on the staging branch/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcileFailedFf: a merge failure the classifier does not recognize refuses as unknown, git's real output attached", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("collide.txt");
    writeFileSync(join(h.dir, "collide.txt"), "untracked on main\n");
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: syncedSuiteGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "unknown", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "main untouched — the merge never started");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /merge failed for an unrecognized reason/);
    assert.match(stderr, /untracked working tree files would be overwritten/, "git's real output reaches the guide, not a swallow");
    assert.match(stderr, /work through the steps under it by hand/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcileFailedFf: an unexpected throw inside the gated reconcile refuses as unknown — the host branch is left untouched", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [42], testArgv: ["true"], timeoutSecs: 5 };
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then exit 1; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, gate, failLine);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "unknown", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives — the failed rebase never moved it");
    assert.match(stderr, /the gated reconcile merge failed unexpectedly/);
    assert.match(stderr, /the host branch was left untouched/);
  } finally {
    h.cleanup();
  }
});

test("#605 an unexpected throw inside the gated rebase refuses as unknown — the host branch is left untouched, staging at its pre-rebase tip", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [42], testArgv: ["true"], timeoutSecs: 5 };
    const { result, stderr } = runSyncInChildWithGitShim(h, gate, "");
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "unknown", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives — the refusal came before the branch moved");
    assert.match(stderr, /a publish gate over the rebased tree failed unexpectedly/);
    assert.match(stderr, /the host branch was left untouched/);
    assert.doesNotMatch(stderr, /AFK sync: .*falls back to the gated reconcile merge/, "a gate throw is a refusal, not a fallback — the divergence never lands untested");
  } finally {
    h.cleanup();
  }
});

test("#529 runBounded: a gate log that cannot be reopened for a run phase fails the gate — the error is the record, never a silent pass", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: ["sh", "-c", 'd="$(dirname "$(dirname "$(pwd)")")/tmp"; for f in "$d"/*.log; do if [ -f "$f" ]; then rm -f "$f" && ln -s "$f" "$f"; fi; done'],
      testArgv: ["true"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.match(r.detail, /cannot write/);
    assert.match(r.detail, /ELOOP/, "the reopened log path is a self-symlink — the open fails, the gate fails closed");
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /provisioning the tree's declared dependencies for the whole-tree gate failed \(the mirror's deps step, verify-local\.sh --only deps --strict\)/);
  } finally {
    h.cleanup();
  }
});

test("#529 exitFunnel: a merge-blocked filing whose catch-write throws still funnels — the strand is reported with the bug blocked", async () => {
  const h = strandedFixture();
  try {
    const chunks = [];
    const errC = {
      stream: {
        write: (s) => {
          if (String(s).includes("could not be filed")) throw new Error("errOut exploded on the filing catch");
          chunks.push(s);
        },
      },
      text: () => chunks.join(""),
    };
    const outC = collector();
    const gh = async () => {
      throw new Error("gh: outage");
    };
    const r = await runQueue({ repoRoot: h.dir, run: async () => ({ iterations: [] }), gh, gateStaging: false, maxTickets: 10, shapeGate: greenShapeGate, suiteGate: syncedSuiteGate, baselineGate: { argv: ["true"], timeoutSecs: 5, targetSecs: 300 }, probeSandbox: greenProbeSandbox, out: outC.stream, errOut: errC.stream });
    assert.equal(r.exitCode, 1);
    assert.ok(r.summary.failed >= 1);
    assert.match(errC.text(), /filing the merge-blocked bug failed/, "the funnel's own guard caught the escape and relayed it");
    assert.doesNotMatch(errC.text(), /could not be filed/, "the escaping write never landed in errOut");
    assert.match(outC.text(), /· stranded \d+ · bug blocked/, "the summary line names the strand and the blocked filing");
  } finally {
    h.cleanup();
  }
});

test("#529 exitFunnel: an exit merge-blocked sweep that throws past its guards is caught — the summary still prints", async () => {
  const h = strandedFixture();
  try {
    const chunks = [];
    const errC = {
      stream: {
        write: (s) => {
          if (String(s).includes("close exploded")) throw new Error("errOut exploded on the close catch");
          chunks.push(s);
        },
      },
      text: () => chunks.join(""),
    };
    const outC = collector();
    const head = h.rev("HEAD");
    const bug = { number: 401, title: "blocked", body: `<!-- afk:merge-blocked tip=${head} -->\nrepair attempts failed: 0`, labels: [] };
    let lists = 0;
    const gh = async (args) => {
      if (args[0] === "issue" && args[1] === "list") {
        lists++;
        if (lists <= 2) throw new Error("gh: outage");
        return JSON.stringify([bug]);
      }
      throw new Error("gh: close exploded");
    };
    const r = await runQueue({ repoRoot: h.dir, run: async () => ({ iterations: [] }), gh, maxTickets: 10, shapeGate: greenShapeGate, suiteGate: syncedSuiteGate, baselineGate: { argv: ["true"], timeoutSecs: 5, targetSecs: 300 }, probeSandbox: greenProbeSandbox, out: outC.stream, errOut: errC.stream });
    assert.equal(r.exitCode, 1);
    assert.match(errC.text(), /the exit merge-blocked sweep failed/, "the funnel caught the escaping sweep error");
    assert.doesNotMatch(errC.text(), /close exploded/, "the escaping write never landed in errOut");
    assert.match(outC.text(), /· stranded \d+ · bug blocked/);
    assert.match(outC.text(), /AFK queue summary/);
  } finally {
    h.cleanup();
  }
});

test("#529 runQueue: a crash inside the loop is funneled, not lost — failed counts, lastRefusal recorded, exit 1", async () => {
  const h = fixture();
  try {
    const chunks = [];
    let outWrites = 0;
    const outC = {
      stream: {
        write: (s) => {
          outWrites++;
          if (outWrites === 1) throw new Error("out exploded");
          chunks.push(s);
        },
      },
      text: () => chunks.join(""),
    };
    const errC = collector();
    const gh = async (args) => {
      if (args[0] === "issue" && args[1] === "list") {
        return JSON.stringify([{ number: 260, title: "the work", body: "plain body", comments: [], labels: [] }]);
      }
      if (args[0] === "api") {
        const n = Number(String(args[1]).match(/(\d+)$/)[1]);
        return JSON.stringify({ number: n, issue_dependencies_summary: { blocked_by: 0 } });
      }
      return "";
    };
    const r = await runQueue({ repoRoot: h.dir, run: async () => ({ iterations: [] }), gh, maxTickets: 10, shapeGate: greenShapeGate, suiteGate: syncedSuiteGate, baselineGate: { argv: ["true"], timeoutSecs: 5, targetSecs: 300 }, probeSandbox: greenProbeSandbox, out: outC.stream, errOut: errC.stream });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "queue loop crashed");
    assert.equal(r.summary.failed, 1);
    assert.match(errC.text(), /the loop crashed/, "the crash is announced on stderr with its stack");
    assert.match(errC.text(), /out exploded/);
    assert.match(outC.text(), /AFK queue summary/, "the summary still prints after the crash");
  } finally {
    h.cleanup();
  }
});

test("#541 the whole-tree gate on the fast-forward path tests the staging tip's tree, records the pass, and runs once per landing", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), tip, "main fast-forwarded to the branch tip");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, `the gate ran exactly once for this landing: ${stderr}`);
    const tipTree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    assert.equal(marks[0], tipTree, "the tested tree is the staging tip's tree — never a merged tree, never main's");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.deepEqual(rec, { tip, head: mainBefore, tree: tipTree, testedAt: rec.testedAt }, "the pass records the tested tree and both tips");
    assert.match(rec.testedAt, /^\d{4}-\d{2}-\d{2}T/, "the record is timestamped");
  } finally {
    h.cleanup();
  }
});

test("#541 a red whole-tree gate refuses the fast-forward: no publish, no success, no pass recorded", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", "echo gate-explosion >&2; exit 3"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(r.deleted, false, "a refusal never deletes the staging branch");
    assert.equal(h.rev("main"), mainBefore, "nothing published — the fast-forward never happened");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    const exists = (p) => { try { readFileSync(p); return true; } catch { return false; } };
    assert.equal(exists(join(h.dir, ".sandcastle", "last-suite-pass.json")), false, "a failed run records nothing — no pass to reuse");
    assert.match(stderr, /the whole-tree gate's verify run \(CI=true npm run verify -- --all --strict\) failed/);
    assert.match(stderr, /no unverified tree ever lands/);
    assert.match(stderr, /gate-explosion/, "the captured gate output reaches the guide");
    assert.match(stderr, /repair session/);
  } finally {
    h.cleanup();
  }
});

test("#541 a whole-tree gate that wedges past its hard bound is killed — a refusal, never a silent skip (fast-forward path)", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sleep", "30"], timeoutSecs: 2 };
    const t0 = Date.now();
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    const took = Date.now() - t0;
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.ok(took < 20000, `the bound must actually fire (took ${took}ms)`);
    assert.match(stderr, /exceeded the hard 2s bound/);
    assert.match(stderr, /AFK_TEST_TIMEOUT_SECS/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.ok(h.rev(BRANCH), "the staging branch survives the timeout refusal");
  } finally {
    h.cleanup();
  }
});

test("#558 a timed-out whole-tree gate names where every domain stood and keeps the evidence reachable", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const tip = h.rev(BRANCH);
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: [
        "sh",
        "-c",
        [
          "echo '   RUN  host — every domain (--all)'",
          "echo '   RUN  afk-run — every domain (--all)'",
          "echo '   RUN  herdr — every domain (--all)'",
          "echo '   RUN  comment-gate — every domain (--all)'",
          "echo '   RUN  contract group — 10 always-run cross-domain pins'",
          "echo '   PASS host — node --test test/'",
          "echo '   FAIL afk-run — node --test afk-run/test/ exited 1'",
          "echo 'domains: contract group progressing — 15s elapsed, 2048 B captured since the previous line'",
          "echo 'domains: herdr still running — 12s elapsed, no output for 12s'",
          "echo '   PASS comment-gate — node --test comment-gate/test/'",
          "mkdir -p \"$(dirname \"$VERIFY_LOG\")\" && printf '%s\\n' '# contract: node --test bin/test/afkslice.test.mjs' > \"$VERIFY_LOG\"",
          "sleep 30",
        ].join("; "),
      ],
      timeoutSecs: 1,
    };
    const t0 = Date.now();
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    const took = Date.now() - t0;
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.ok(took < 20000, `the bound must actually fire (took ${took}ms)`);
    assert.match(stderr, /exceeded the hard 1s bound/);
    assert.match(stderr, /AFK_TEST_TIMEOUT_SECS/);
    assert.match(stderr, /^ {4}Where each domain stood when the verify run was killed:$/m);
    assert.match(stderr, /^ {8}host\s+finished — PASS$/m);
    assert.match(stderr, /^ {8}afk-run\s+finished — FAIL$/m);
    assert.match(stderr, /^ {8}comment-gate\s+finished — PASS$/m);
    assert.match(
      stderr,
      /^ {8}herdr\s+still running at the kill — last progress mark 12s elapsed$/m,
      `the quiet line must serve as the wedged domain's last mark:\n${stderr}`,
    );
    assert.match(stderr, /^ {8}contract group\s+still running at the kill — last progress mark 15s elapsed$/m, `the unfinished domain is named with its last mark:\n${stderr}`);
    const kept = stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+\.log)/);
    assert.ok(kept, `the refusal names the kept captured log:\n${stderr}`);
    assert.ok(existsSync(join(h.dir, ".sandcastle", "logs", kept[1])), "the captured gate log still exists at assertion time");
    const durable = stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+)\/ \(verify-local\.log/);
    assert.ok(durable, `the refusal names the durable per-domain TAP directory:\n${stderr}`);
    assert.ok(existsSync(join(h.dir, ".sandcastle", "logs", durable[1], "verify-local.log")), "the durable TAP directory and its merged stream still exist at assertion time");
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives the timeout refusal");
  } finally {
    h.cleanup();
  }
});

test("#558 a green whole-tree gate leaves no gate-evidence directory behind — the pass record alone survives", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: [
        "sh",
        "-c",
        `mkdir -p "$(dirname "$VERIFY_LOG")" && printf '%s\\n' '# host: ok' > "$VERIFY_LOG"`,
      ],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(rec.tip, tip, "the pass record is written as before");
    const leftovers = h.sh("ls -A .sandcastle/logs 2>/dev/null || true").stdout.trim();
    assert.equal(leftovers, "coverage-capture", `no gate-evidence directory survives a green run — only #654's capture basis persists by design (the coverage gate scores it and later landings reuse it):\n${leftovers}`);
    const gateDirs = h.sh("ls -A .sandcastle/logs/coverage-capture 2>/dev/null || true").stdout.trim();
    assert.ok(!gateDirs.includes("gate-"), "no per-gate evidence directory is left behind");
    const tmp = h.sh("ls -A tmp 2>/dev/null | wc -l").stdout.trim();
    assert.equal(tmp, "0", "the throwaway worktree and its log are removed as before");
  } finally {
    h.cleanup();
  }
});

test("#594 the whole-tree gate creates its durable evidence directory before the verify run — a verify script that writes straight into it works", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: [
        "sh",
        "-c",
        [
          `printf '%s\\n' '# host: red' > "$VERIFY_LOG.host-0.log"`,
          `printf '%s\\n' '# host: red' > "$VERIFY_LOG"`,
          "exit 1",
        ].join("; "),
      ],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    const durable = stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+)\/ \(verify-local\.log/);
    assert.ok(durable, `the refusal names the durable per-domain TAP directory the gate created:\n${stderr}`);
    assert.ok(
      existsSync(join(h.dir, ".sandcastle", "logs", durable[1], "verify-local.log.host-0.log")),
      "the domain TAP the verify script wrote without making a directory survives the throwaway worktree's removal",
    );
    assert.equal(h.rev("main"), mainBefore, "nothing published");
  } finally {
    h.cleanup();
  }
});

test("#558 the timeout table falls back honestly when the kill landed before the domains runner announced anything", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sleep", "30"], timeoutSecs: 2 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite");
    assert.match(stderr, /the captured output carries no domains-runner lines — the kill landed before the domains runner announced any domain/);
    assert.doesNotMatch(stderr, /still running at the kill/);
  } finally {
    h.cleanup();
  }
});

test("#541 a whole-tree gate whose install cannot run refuses fail-closed — a step that cannot run is not a pass", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: ["definitely-not-a-real-binary-541"], testArgv: ["true"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    const exists = (p) => { try { readFileSync(p); return true; } catch { return false; } };
    assert.equal(exists(join(h.dir, ".sandcastle", "last-suite-pass.json")), false, "no pass recorded — an unrunnable step proves nothing");
    assert.match(stderr, /dependency install for the whole-tree gate failed/);
    assert.match(stderr, /fail closed/);
  } finally {
    h.cleanup();
  }
});

test("#605/#541 the non-ff boundary tests the rebased tree, and a fresh publishable head forces a rerun — a pass is never reused across tickets", async () => {
  const h = fixture();
  try {
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const mkGate = () => ({
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
      timeoutSecs: 5,
    });
    h.commitOn("t1.txt");
    const first = await runSync(h, { suiteGate: mkGate() });
    assert.equal(first.r.outcome, "synced", `stderr: ${first.stderr}`);
    assert.equal(first.r.via, "ff");
    const tip2 = h.commitOn("t2.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const second = await runSync(h, { suiteGate: mkGate() });
    assert.equal(second.r.outcome, "synced", `stderr: ${second.stderr}`);
    assert.equal(second.r.via, "rebase", "main moved under the run — the boundary takes the gated rebase path");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 2, "the landing gate ran again — the recorded pass never covers a different ticket's tree");
    const rebasedTree = h.git(["rev-parse", "main^{tree}"]).stdout.trim();
    assert.equal(marks[1], rebasedTree, "the non-ff boundary tests the rebased tree — main's tree after the fast-forward is exactly that rebased tree");
    const tip2Tree = h.git(["rev-parse", `${tip2}^{tree}`]).stdout.trim();
    assert.notEqual(marks[1], tip2Tree, "the tested tree is the rebased tree, not the staging tip's");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(rec.tree, rebasedTree, "the record tracks the rebased tree after the rebase landing");
  } finally {
    h.cleanup();
  }
});

test("#541 a recorded pass is reused only while the tested tree and both tips are unchanged — a foreign merge failure never re-runs the gate", async () => {
  const h = fixture();
  try {
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
      timeoutSecs: 5,
    };
    const tip = h.commitOn();
    const failLine = `if [ "$1" = "merge" ] && [ "$2" = "--ff-only" ]; then echo "simulated foreign merge failure" >&2; exit 128; fi`;
    const first = runSyncInChildWithGitShim(h, gate, failLine);
    assert.equal(first.result.outcome, "refused");
    assert.equal(first.result.kind, "unknown", `stderr: ${first.stderr}`);
    assert.match(first.stderr, /testing the whole tree before landing/, "the gate ran before the failed merge");
    const afterFirst = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(afterFirst.length, 1, "the gate ran exactly once before the refusal");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(rec.tip, tip, "the pass survived the refusal — the refusal was not the gate's");
    const second = await runSync(h, { suiteGate: gate });
    assert.equal(second.r.outcome, "synced", `stderr: ${second.stderr}`);
    assert.equal(second.r.via, "ff");
    assert.match(second.stderr, /reuses the recorded whole-tree pass/, "the retry reuses the pass — same tree, same tips");
    const afterSecond = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(afterSecond.length, 1, "the gate did not re-run for the identical publishable head");
  } finally {
    h.cleanup();
  }
});

test("#541 a nothing-to-sync boundary never runs the whole-tree gate — a red gate still lands an up-to-date branch", async () => {
  const h = fixture();
  try {
    h.git(["branch", BRANCH, h.rev("main")]);
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.commits, 0);
    assert.equal(r.deleted, true);
    const exists = (p) => { try { readFileSync(p); return true; } catch { return false; } };
    assert.equal(exists(marksPath), false, "zero commits → no gate, no worktree, no install");
    assert.doesNotMatch(stderr, /whole-tree gate/);
  } finally {
    h.cleanup();
  }
});

function commitLandedTicket(h, n) {
  h.git(["checkout", "-q", "main"]);
  writeFileSync(join(h.dir, `landed-${n}.txt`), `#${n}\n`);
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", `#${n}: landed earlier`]);
}

function commitPendingTicket(h, n, file = null) {
  h.git(["checkout", "-q", "-B", BRANCH]);
  writeFileSync(join(h.dir, file ?? `pending-${n}.txt`), `#${n}\n`);
  h.git(["add", "-A"]);
  h.git(["commit", "-q", "-m", `#${n}: the crossing work`]);
  const tip = h.git(["rev-parse", "HEAD"]).stdout.trim();
  h.git(["checkout", "-q", "main"]);
  return tip;
}

test("#605 lost race after a clean rebase: exactly one rebase attempt, the boundary falls back and the gated reconcile merge lands it — the gate runs at most twice", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`], timeoutSecs: 5 };
    const cnt = join(h.dir, ".ff-count.txt");
    const failLine = `if [ "$1" = "merge" ] && [ "$2" = "--ff-only" ]; then n=$(cat ${JSON.stringify(cnt)} 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > ${JSON.stringify(cnt)}; if [ "$n" = "1" ]; then echo "fatal: Not possible to fast-forward, aborting." >&2; exit 128; fi; echo "simulated lost race" >&2; exit 1; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, gate, failLine);
    assert.equal(result.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(result.via, "reconcile", "the lost race falls back to the gated reconcile merge");
    assert.match(stderr, /could not fast-forward/);
    assert.match(stderr, /falls back to the gated reconcile merge/);
    const parents = h.git(["rev-list", "--parents", "-1", "main"]).stdout.trim().split(/\s+/);
    assert.equal(parents.length, 3, "the fallback lands a true merge commit");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.ok(marks.length >= 1 && marks.length <= 2, `the whole-tree gate judged the publishable tree at most twice: ${marks.length}`);
    assert.equal(marks[marks.length - 1], h.git(["rev-parse", "main^{tree}"]).stdout.trim(), "the last judged tree is the landed tree");
    assert.equal(h.rev(BRANCH), null, "the branch is deleted after the fallback lands");
  } finally {
    h.cleanup();
  }
});

test("#605 the deep gate runs on the crossing publish through the rebase path — the rebased tree is what the deep test judges", async () => {
  const h = fixture();
  try {
    for (const n of [201, 202, 203, 204]) commitLandedTicket(h, n);
    commitPendingTicket(h, 205);
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath) });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, `the deep gate ran exactly once for this landing: ${stderr}`);
    const landedTree = h.git(["rev-parse", "main^{tree}"]).stdout.trim();
    assert.equal(marks[0], landedTree, "the deep gate tests the publishable tree — the rebased tree on the rebase path");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-deep-pass.json"), "utf8"));
    assert.equal(rec.tree, landedTree, "the deep pass records the rebased tree");
    assert.equal(rec.head, mainBefore, "the deep pass records the frozen main tip it was tested against");
    assert.equal(existsDeep(h, "deepRequired"), false, "the pass clears the deepRequired marker");
  } finally {
    h.cleanup();
  }
});

test("#605 a red deep gate refuses the rebase landing fail-closed — the staging branch stays at its pre-rebase tip", async () => {
  const h = fixture();
  try {
    for (const n of [201, 202, 203, 204]) commitLandedTicket(h, n);
    const tip = commitPendingTicket(h, 205);
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { argv: ["false"], minTickets: 5, timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the refused rebase leaves the branch at its pre-rebase tip");
    assert.equal(existsDeep(h, "deepRequired"), true, "the marker stands — the requirement survives the refusal");
  } finally {
    h.cleanup();
  }
});

test("#605 pass reuse keys on the tree oid: a stale tip with the same tree authorizes the rebase landing, a different tree never does", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("shared.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const base = h.git(["merge-base", "main", BRANCH]).stdout.trim();
    const wt = join(h.dir, "tmp", "rebase-probe");
    h.git(["worktree", "add", "--detach", wt, tip]);
    h.git(["-C", wt, "rebase", "--onto", mainBefore, base]);
    const rebasedTree = h.git(["-C", wt, "rev-parse", "HEAD^{tree}"]).stdout.trim();
    h.git(["worktree", "remove", "--force", wt]);
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`], timeoutSecs: 5 };
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), JSON.stringify({ tip: "f".repeat(40), head: mainBefore, tree: rebasedTree, testedAt: "2026-01-01T00:00:00.000Z" }));
    plantCapture(h, rebasedTree);
    const first = await runSync(h, { suiteGate: gate });
    assert.equal(first.r.outcome, "synced", `stderr: ${first.stderr}`);
    assert.equal(first.r.via, "rebase");
    assert.match(first.stderr, /record keys on the tree oid/, "the reuse line names the key the record carries");
    assert.ok(!existsSync(marksPath), "the gate never re-ran — the recorded tree is exactly the rebased tree");
    assert.equal(h.git(["rev-parse", "main^{tree}"]).stdout.trim(), rebasedTree, "main holds exactly the rebased tree — a rebase mints a fresh commit (its committer timestamp is the wall clock), so the tree, never the oid, is the identity the reuse claim carries");
    assert.equal(h.git(["rev-parse", "main^"]).stdout.trim(), mainBefore, "main fast-forwarded onto one new commit on the old tip — no merge commit");
    assert.notEqual(h.rev("main"), tip, "the staging tip was never landed as-is");
    assert.equal(first.r.rebaseFrom, tip, "the mapping still names the pre-rebase tip — reuse never hides the rewrite");
  } finally {
    h.cleanup();
  }
});

test("#605 a stale pass with a different tree forces a rerun on the rebase path — a rewritten tree can never inherit a stale pass", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("shared.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const stagingTree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`], timeoutSecs: 5 };
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), JSON.stringify({ tip: "f".repeat(40), head: mainBefore, tree: stagingTree, testedAt: "2026-01-01T00:00:00.000Z" }));
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase");
    assert.equal(readFileSync(marksPath, "utf8").trim().split("\n").length, 1, "the gate re-ran — the recorded tree is the pre-rebase tree, not the rebased one");
    assert.equal(readFileSync(marksPath, "utf8").trim().split("\n")[0], h.git(["rev-parse", "main^{tree}"]).stdout.trim(), "the rerun judged the rebased tree");
  } finally {
    h.cleanup();
  }
});

function plantSuitePass(h, { tip, head, tree }) {
  mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), JSON.stringify({ tip, head, tree, testedAt: "2026-01-01T00:00:00.000Z" }));
}

test("#663 a reused whole-tree pass never skips the capture: a missing capture record triggers the top-up in its own worktree, and the verify run stays skipped", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    plantSuitePass(h, { tip, head: h.rev("main"), tree });
    const suiteMarks = join(h.dir, "suite-marks.txt");
    const captureMarks = join(h.dir, "capture-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf 'y\\n' >> ${suiteMarks}`],
      captureArgv: ["sh", "-c", `printf 'x\\n' >> ${captureMarks}; node fake-capture.cjs`],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.match(stderr, /reuses the recorded whole-tree pass/);
    assert.match(stderr, /must produce the judged tree's coverage capture first/);
    assert.match(stderr, /no capture record exists for the judged tree/);
    assert.match(stderr, /the verify run is not re-run — the recorded pass stands/);
    assert.equal(existsSync(suiteMarks), false, "the verify run never re-ran — the recorded pass stands");
    assert.equal(existsSync(captureMarks), true, "the capture steps ran — the top-up produced the basis the coverage gate scores");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "logs", "coverage-capture", `${tree}.json`), "utf8"));
    assert.equal(rec.tree, tree, "the top-up's record is keyed to the judged tree");
    assert.match(rec.capturedIn, /tmp[/\\]afk-recapture-/, "the record names the throwaway worktree the capture ran in, never the host-tree root");
  } finally {
    h.cleanup();
  }
});

test("#663 a reused pass whose capture record is keyed to another tree triggers the top-up with the stale-capture why, and the fresh record replaces the basis", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    plantSuitePass(h, { tip, head: h.rev("main"), tree });
    const capDir = join(h.dir, ".sandcastle", "logs", "coverage-capture");
    mkdirSync(capDir, { recursive: true });
    writeFileSync(join(capDir, `${tree}.json`), JSON.stringify({ tree: "f".repeat(40), tip: "f".repeat(40), head: null, testedAt: "2026-01-01T00:00:00.000Z" }));
    writeFileSync(join(capDir, `${tree}.info`), "");
    const captureMarks = join(h.dir, "capture-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["true"],
      captureArgv: ["sh", "-c", `printf 'x\\n' >> ${captureMarks}; node fake-capture.cjs`],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.match(stderr, /the capture record names a different tree \(a stale capture\)/);
    assert.equal((readFileSync(captureMarks, "utf8").match(/x/g) ?? []).length, 1, "the capture ran exactly once — for the judged tree");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "logs", "coverage-capture", `${tree}.json`), "utf8"));
    assert.equal(rec.tree, tree);
  } finally {
    h.cleanup();
  }
});

test("#663 a top-up capture that fails refuses at the suite gate — never a pass, never a silent skip, and the recorded pass survives for the retry", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    plantSuitePass(h, { tip, head: h.rev("main"), tree });
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], captureArgv: ["false"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /must produce the judged tree's coverage capture first/);
    assert.match(stderr, /no capture, no landing, so the whole-tree pass is not recorded/);
    assert.equal(h.rev("main"), mainBefore, "main was never touched");
    assert.equal(h.rev(BRANCH), tip, "the staging branch keeps the commit");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(rec.tree, tree, "the recorded pass survives the refusal — the retry reuses it and re-attempts the capture");
  } finally {
    h.cleanup();
  }
});

test("#663 a gate that declares no capture step reuses without any top-up — the capture-less reuse stands and the coverage gate refuses it measured-only", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    plantSuitePass(h, { tip, head: h.rev("main"), tree: h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim() });
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], captureArgv: [], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "coverage");
    assert.match(stderr, /reuses the recorded whole-tree pass/);
    assert.doesNotMatch(stderr, /must produce the judged tree's coverage capture first/, "no capture step declared — nothing to top up, the gate refuses measured-only");
  } finally {
    h.cleanup();
  }
});

test("#663 the candidate host gate's own reuse branch tops up the missing capture — a reused candidate green always has a basis", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    plantSuitePass(h, { tip, head: h.rev("main"), tree });
    const captureMarks = join(h.dir, "capture-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["true"],
      captureArgv: ["sh", "-c", `printf 'x\\n' >> ${captureMarks}; node fake-capture.cjs`],
      timeoutSecs: 5,
    };
    const c = collector();
    const res = await runCandidateHostGate({ root: h.dir, tree, tip, head: h.rev("main"), gate, out: c.stream });
    assert.deepEqual(res, { reused: true });
    assert.match(c.text(), /must produce the judged tree's coverage capture first/);
    assert.equal(existsSync(captureMarks), true, "the capture ran at the candidate phase too — the reuse never skips it");
  } finally {
    h.cleanup();
  }
});

const greenDeepGate = (marksPath) => ({
  argv: ["bash", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
  minTickets: 5,
  timeoutSecs: 5,
});

const existsDeep = (h, name) => {
  try {
    readFileSync(join(h.dir, ".sandcastle", name));
    return true;
  } catch {
    return false;
  }
};

test("#542 the deep gate runs on the crossing publish — four landed tickets plus the pending one reaches five — and a green run records the pass and clears the marker", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const tip = commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath) });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), tip, "the green deep gate lets the crossing publish land");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, `the deep gate ran exactly once for this landing: ${stderr}`);
    const tipTree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    assert.equal(marks[0], tipTree, "the deep gate tests the publishable tree — the staging tip's tree on the fast-forward path");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-deep-pass.json"), "utf8"));
    assert.deepEqual(rec, { tip, head: mainBefore, tree: tipTree, testedAt: rec.testedAt }, "the deep pass records the tested tree and both tips");
    assert.match(rec.testedAt, /^\d{4}-\d{2}-\d{2}T/, "the record is timestamped");
    assert.equal(existsDeep(h, "deepRequired"), false, "the pass clears the deepRequired marker");
    assert.match(stderr, /distinct landed tickets to 5, at or past the 5-ticket threshold/);
    assert.match(stderr, /AFK_DEEP_MIN_TICKETS/);
    assert.match(stderr, /RPI_E2E=1 bash test\/e2e\/smoke\.sh/);
  } finally {
    h.cleanup();
  }
});

test("#542 four distinct landed tickets do not trigger the deep gate — the threshold is not met and no marker is written", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103]) commitLandedTicket(h, n);
    commitPendingTicket(h, 104);
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath) });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const marks = existsDeep(h, "deep-marks.txt") ? readFileSync(marksPath, "utf8").trim().split("\n") : [];
    assert.equal(marks.length, 0, "the deep gate never ran below the threshold");
    assert.equal(existsDeep(h, "deepRequired"), false, "no marker below the threshold");
    assert.doesNotMatch(stderr, /host full system test/);
  } finally {
    h.cleanup();
  }
});

test("#542 a red deep gate refuses the crossing publish: no landing, the marker stands, no pass recorded, kind deep", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const tip = commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const gate = { argv: ["sh", "-c", "echo deep-gate-explosion >&2; exit 7"], minTickets: 5, timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(r.deleted, false, "a refusal never deletes the staging branch");
    assert.equal(h.rev("main"), mainBefore, "nothing published — the crossing is held on afk/staging");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "deepRequired"), "utf8"));
    assert.equal(rec.landed, 5, "the marker records the union count that triggered the requirement");
    assert.equal(rec.minTickets, 5);
    assert.deepEqual(rec.pending, [105]);
    assert.equal(existsDeep(h, "last-deep-pass.json"), false, "a failed run records nothing — no pass to reuse");
    assert.match(stderr, /the deepRequired marker stands/);
    assert.match(stderr, /no publish and no success summary/);
    assert.match(stderr, /deep-gate-explosion/, "the captured gate output reaches the guide");
    assert.match(stderr, /repair session/);
  } finally {
    h.cleanup();
  }
});

test("#542 a deep gate that wedges past its hard bound is killed — a refusal, never a silent skip, and the marker stands", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const gate = { argv: ["sleep", "30"], minTickets: 5, timeoutSecs: 2 };
    const t0 = Date.now();
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    const took = Date.now() - t0;
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.ok(took < 20000, `the bound must actually fire (took ${took}ms)`);
    assert.match(stderr, /exceeded the hard 2s bound/);
    assert.match(stderr, /AFK_DEEP_TIMEOUT_SECS/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.equal(existsDeep(h, "deepRequired"), true, "a timeout leaves the marker set — the requirement survives the kill");
    assert.equal(existsDeep(h, "last-deep-pass.json"), false, "a timed-out run records nothing");
  } finally {
    h.cleanup();
  }
});

test("#542 a standing deepRequired marker gates a landing with no threshold crossing — a crash mid-test or restart re-runs the deep test", async () => {
  const h = fixture();
  try {
    commitLandedTicket(h, 101);
    commitPendingTicket(h, 102);
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(
      join(h.dir, ".sandcastle", "deepRequired"),
      `${JSON.stringify({ requiredAt: "2026-11-11T00:00:00.000Z", landed: 5, minTickets: 5, pending: [104], source: "a crashed predecessor" }, null, 2)}\n`,
    );
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath) });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, "the standing marker gates the landing even though the count is 2");
    assert.match(stderr, /the deepRequired marker stands/, "the marker case announces itself, distinct from the threshold case");
    assert.match(stderr, /written when the run's distinct landed tickets reached 5/);
    assert.equal(existsDeep(h, "deepRequired"), false, "the pass clears the marker a crash left behind");
  } finally {
    h.cleanup();
  }
});

test("#543 a skip outcome in the deep gate refuses: exit 0 with a named skip line is a did-not-run failure — the marker stands, nothing recorded, nothing published", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const gate = {
      argv: ["bash", "-c", 'printf \'%s\\n\' "skip: docker unavailable (CLI or daemon) — the E2E smoke needs a running docker (colima); see test/e2e/host-wizard.sh"; exit 0'],
      minTickets: 5,
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing published — a did-not-run gate never clears the requirement");
    assert.equal(existsDeep(h, "deepRequired"), true, "the marker stands — a skip is not a pass");
    assert.equal(existsDeep(h, "last-deep-pass.json"), false, "a skipped run records nothing");
    assert.match(stderr, /did-not-run outcome is a failure when the gate requires it, never a skip/, "the rule names itself in the guide");
    assert.match(stderr, /skip: docker unavailable \(CLI or daemon\)/, "the named reason travels with the refusal");
    assert.doesNotMatch(stderr, /cleared the deep gate/, "the old relay is gone");
  } finally {
    h.cleanup();
  }
});

test("#543 docker absence fails the deep gate: the smoke's named did-not-run error refuses the crossing, the marker stands, the repair names the host-side remedy", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const gate = {
      argv: ["bash", "-c", 'printf \'%s\\n\' "ERROR: docker unavailable (CLI or daemon) — the gate requires the host full system test to RUN (RPI_E2E=1): a did-not-run outcome is a failure, never a skip (#543). Bring docker up (colima) per test/e2e/host-wizard.sh, then re-run." >&2; exit 1'],
      minTickets: 5,
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing publishes — with docker absent the gate fails");
    assert.equal(existsDeep(h, "deepRequired"), true, "the marker stands");
    assert.equal(existsDeep(h, "last-deep-pass.json"), false, "a did-not-run gate records nothing");
    assert.match(stderr, /docker is unavailable \(CLI or daemon\) on this host/, "the refusal names the cause");
    assert.match(stderr, /never vacuous at a gate/, "the rule rides the guide");
    assert.match(stderr, /test\/e2e\/host-wizard\.sh walks the steps/, "the host-side remedy, not a code fix");
  } finally {
    h.cleanup();
  }
});

test("#542 a deep gate misconfigured with no command refuses fail-closed — an untestable crossing never publishes", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: { argv: [], minTickets: 5, timeoutSecs: 5 } });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.match(stderr, /the deep gate is misconfigured \(no command\)/);
    assert.match(stderr, /fail closed/);
  } finally {
    h.cleanup();
  }
});

test("#542 a recorded deep pass is reused only while the tested tree and both tips are unchanged — a foreign merge failure never re-runs the deep test", async () => {
  const h = fixture();
  try {
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const deepGate = greenDeepGate(marksPath);
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const tip = commitPendingTicket(h, 105);
    const failLine = `if [ "$1" = "merge" ] && [ "$2" = "--ff-only" ]; then echo "simulated foreign merge failure" >&2; exit 128; fi`;
    const first = runSyncInChildWithGitShim(h, greenGate, failLine, deepGate);
    assert.equal(first.result.outcome, "refused");
    assert.equal(first.result.kind, "unknown", `stderr: ${first.stderr}`);
    assert.match(first.stderr, /running the host full system test before landing/, "the gate ran before the failed merge");
    assert.equal(readFileSync(marksPath, "utf8").trim().split("\n").length, 1, "the crossing ran the deep gate exactly once before the refusal");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-deep-pass.json"), "utf8"));
    assert.equal(rec.tip, tip, "the pass survived the refusal — the refusal was not the gate's");
    const second = await runSync(h, { suiteGate: greenGate, deepGate });
    assert.equal(second.r.outcome, "synced", `stderr: ${second.stderr}`);
    assert.match(second.stderr, /reuses the recorded deep-gate pass/, "the recorded pass covers the retry — the gate is green and nothing changed");
    assert.equal(readFileSync(marksPath, "utf8").trim().split("\n").length, 1, "the reuse did not re-run the deep gate");
    assert.equal(existsDeep(h, "deepRequired"), false, "the reuse clears a marker the crash left behind");
    assert.equal(h.rev("main"), tip, "the retried landing landed");
  } finally {
    h.cleanup();
  }
});

function requiresFixture(requiresByDomain) {
  const h = fixture();
  mkdirSync(join(h.dir, ".github", "scripts"), { recursive: true });
  copyFileSync(resolve(ROOT, ".github", "scripts", "verify-local.sh"), join(h.dir, ".github", "scripts", "verify-local.sh"));
  cpSync(resolve(ROOT, ".github", "scripts", "verifylocallib"), join(h.dir, ".github", "scripts", "verifylocallib"), { recursive: true });
  writeFileSync(
    join(h.dir, "domains.json"),
    JSON.stringify({ version: 1, domains: requiresByDomain.map((requires, i) => ({ name: `d${i}`, requires })) }),
  );
  h.git(["add", "domains.json", ".github/scripts/verify-local.sh", ".github/scripts/verifylocallib"]);
  h.git(["commit", "-q", "-m", "declare dependencies"]);
  return h;
}

test("#573 the whole-tree gate's install phase provisions every declared requires path through the mirror's deps step, each hint once, in manifest order", async () => {
  const marksDir = mkdtempSync(join(tmpdir(), "afkmarks-"));
  const marks = join(marksDir, "hints.txt");
  const h = requiresFixture([
    [
      { path: "tool-one/node_modules", hint: `mkdir -p tool-one/node_modules && printf 'one\\n' >> ${marks}` },
      { path: "tool-two/node_modules", hint: `mkdir -p tool-two/node_modules && printf 'two\\n' >> ${marks}` },
    ],
    [{ path: "tool-two-again/node_modules", hint: `mkdir -p tool-two/node_modules && printf 'two\\n' >> ${marks}` }],
  ]);
  try {
    h.commitOn();
    const gate = { ...syncedSuiteGate, installArgv: ["true"] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.deepEqual(readFileSync(marks, "utf8").trim().split("\n"), ["one", "two"], "the duplicated hint ran once — a landing installs each declared dependency exactly once, via the one deps step");
  } finally {
    h.cleanup();
    rmSync(marksDir, { recursive: true, force: true });
  }
});

test("#573 a declared requires hint that fails refuses the landing as a capability refusal carrying the anchored install line — an unprovisioned tree never lands", async () => {
  const h = requiresFixture([[{ path: "tool/node_modules", hint: "sh -c 'echo the-hint-broke >&2; exit 3'" }]]);
  try {
    const tip = h.rev(BRANCH) ?? h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, installArgv: ["true"] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.match(stderr, /the whole-tree gate cannot run on this host — install sh -c 'echo the-hint-broke >&2; exit 3'/);
    assert.match(stderr, /FAIL deps — the step cannot run here: install sh -c 'echo the-hint-broke >&2; exit 3'/, "the anchored line #570's routing parses");
    assert.match(stderr, /the-hint-broke/, "the hint's own output is the evidence");
    assert.match(stderr, /fail closed|nothing lands|installing it and re-running/);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives the refusal");
  } finally {
    h.cleanup();
  }
});

test("#586 the reconcile merge refused before it starts by an untracked collision: kind merge, the collision repair, git's real output", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("collide.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, testArgv: ["sh", "-c", `printf 'untracked\\n' > ${JSON.stringify(join(h.dir, "collide.txt"))}`] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "merge", `stderr: ${stderr}`);
    assert.match(stderr, /the reconcile merge refused before it started \(an untracked file would be overwritten, or a git lock is held\)/);
    assert.match(stderr, /nothing was merged and the tree is unchanged/);
    assert.match(stderr, /Clear the named collision or lock, then re-run the launcher/);
    assert.match(stderr, /untracked working tree files would be overwritten/, "git's real output reaches the guide, not a swallow");
    assert.match(r.detail, /untracked working tree files would be overwritten/);
    assert.equal(h.rev("main"), mainBefore, "main is untouched — the merge never started");
    assert.notEqual(h.rev(BRANCH), tip, "the gated rebase moved the branch before the merge refused — the rebased tip survives for inspection");
    assert.equal(h.rev(`${h.rev(BRANCH)}^`), mainBefore, "the surviving branch points at the rebased tip — built on main's frozen tip");
    assert.notEqual(h.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status, 0, "no merge is left in progress");
  } finally {
    h.cleanup();
  }
});

test("#586 the reconcile merge refused before it starts by a dirty tracked file: kind merge, the collision repair, git's real output", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("base.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, testArgv: ["sh", "-c", `printf 'dirt\\n' >> ${JSON.stringify(join(h.dir, "base.txt"))}`] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "merge", `stderr: ${stderr}`);
    assert.match(stderr, /the reconcile merge refused before it started \(an untracked file would be overwritten, or a git lock is held\)/);
    assert.match(stderr, /nothing was merged and the tree is unchanged/);
    assert.match(stderr, /Your local changes to the following files would be overwritten/, "git's real output reaches the guide, not a swallow");
    assert.match(r.detail, /Your local changes to the following files would be overwritten/);
    assert.equal(h.rev("main"), mainBefore, "main is untouched — the merge never started");
    assert.notEqual(h.rev(BRANCH), tip, "the gated rebase moved the branch before the merge refused — the rebased tip survives for inspection");
    assert.equal(h.rev(`${h.rev(BRANCH)}^`), mainBefore, "the surviving branch points at the rebased tip — built on main's frozen tip");
    assert.notEqual(h.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status, 0, "no merge is left in progress");
  } finally {
    h.cleanup();
  }
});

test("#586 a held index.lock refuses the reconcile merge, git's real output naming the lock — which arm it lands in is git's business", async () => {
  const h = fixture();
  mkdirSync(join(h.dir, ".github", "scripts"), { recursive: true });
  copyFileSync(resolve(ROOT, ".github", "scripts", "verify-local.sh"), join(h.dir, ".github", "scripts", "verify-local.sh"));
  cpSync(resolve(ROOT, ".github", "scripts", "verifylocallib"), join(h.dir, ".github", "scripts", "verifylocallib"), { recursive: true });
  h.git(["add", ".github/scripts/verify-local.sh", ".github/scripts/verifylocallib"]);
  h.git(["commit", "-q", "-m", "ship the mirror"]);
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, installArgv: ["sh", "-c", `printf '' > ${JSON.stringify(join(h.dir, ".git", "index.lock"))}`] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.ok(["merge", "hook"].includes(r.kind), `a held lock is never a pass: kind ${r.kind}\n${stderr}`);
    assert.match(r.detail, /index\.lock|Unable to write index/, "git names the held lock, and that name is the detail the caller gets");
    assert.match(stderr, /the reconcile merge (was )?refused/);
    if (r.kind === "hook") {
      assert.match(stderr, /WARNING: MERGE_HEAD survived the abort/, "a merge that started is reported as started, with the by-hand warning");
    }
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.notEqual(h.rev(BRANCH), tip, "the branch -f is not blocked by the held lock — the rebased tip survives for inspection");
    assert.equal(h.rev(`${h.rev(BRANCH)}^`), mainBefore, "the surviving branch points at the rebased tip — built on main's frozen tip");
  } finally {
    h.cleanup();
  }
});

test("#586 a publish gate that throws refuses as unknown: the host branch is untouched and the repair says so", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, installArgv: [42] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "unknown", `stderr: ${stderr}`);
    assert.match(stderr, /a publish gate failed unexpectedly/);
    assert.match(stderr, /the host branch was left untouched; the refusal stands/);
    assert.equal(h.rev("main"), mainBefore, "the fail-closed path never publishes");
    assert.equal(h.rev(BRANCH), tip, "the run's commits stay on the staging branch");
  } finally {
    h.cleanup();
  }
});

const EGRESS_STUB_PLAN = {
  mode: "docker",
  mechanism: "docker",
  image: "sandcastle:run-pi-in-colima-afk",
  root: "/repo",
  cwd: "/repo/tmp/wt",
  aliasMount: true,
  workdir: "/home/agent/workspace",
  extraMount: null,
  shadows: [],
  containerName: "sandcastle-egress-9-ab",
  probe: {},
};

function writeEgressStub(dir, planJson) {
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  writeFileSync(
    join(dir, ".github", "scripts", "egress-deny.mjs"),
    [
      "import { appendFileSync } from 'node:fs';",
      "import { execFileSync } from 'node:child_process';",
      `const trace = ${JSON.stringify(join(dir, "egress-trace.jsonl"))};`,
      `const plan = ${JSON.stringify(planJson)};`,
      "if (process.argv[2] === 'plan') { process.stdout.write(JSON.stringify(plan) + '\\n'); process.exit(0); }",
      "if (process.argv[2] === 'exec' && process.argv.includes('rev-parse')) { process.stdout.write(execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' })); process.exit(0); }",
      "if (process.argv[2] === 'exec') { appendFileSync(trace, JSON.stringify(process.argv.slice(2)) + '\\n'); process.exit(0); }",
      "process.exit(2);",
      "",
    ].join("\n"),
  );
}

test("#568: the landing refuses when the tree's egress deny has no mechanism — kind capability, nothing lands, the branch kept", async () => {
  const h = fixture();
  try {
    writeEgressStub(h.dir, { mode: "none", mechanism: null, probe: { unshare: "stubbed: no unshare", docker: "stubbed: no docker", image: null } });
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "stub the deny seam"]);
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "capability");
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), mainBefore, "host HEAD unchanged — nothing reached main");
    assert.equal(h.rev(BRANCH), tip, "the commits stay on the staging branch");
    assert.match(stderr, /subprocess egress deny \(#568\)/);
    assert.match(stderr, /no deny mechanism is available here \(unshare: stubbed: no unshare; docker: stubbed: no docker\)/);
    assert.match(stderr, /install a mechanism/, "the guide names the repair, never a bypass");
  } finally {
    h.cleanup();
  }
});

test("#568: the landing wraps the gate in the deny CLI's exec and passes the plan through unchanged", async () => {
  const h = fixture();
  try {
    writeEgressStub(h.dir, EGRESS_STUB_PLAN);
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "stub the deny seam"]);
    const tip = h.commitOn();
    plantCapture(h, h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim());
    rmSync(join(h.dir, "egress-trace.jsonl"), { force: true });
    const { r } = await runSync(h, { suiteGate: { installArgv: [], testArgv: ["true"], captureArgv: [], timeoutSecs: 7 } });
    assert.equal(r.outcome, "synced", stderrOf(r));
    const trace = readFileSync(join(h.dir, "egress-trace.jsonl"), "utf8").trim().split("\n");
    assert.equal(trace.length, 1, "the gate ran exactly once, under one deny exec");
    const argv = JSON.parse(trace[0]);
    assert.equal(argv[0], "exec");
    assert.equal(argv[1], "--plan");
    assert.deepEqual(JSON.parse(argv[2]), EGRESS_STUB_PLAN, "the plan reaches the exec unchanged");
    assert.equal(argv[3], "--");
    assert.deepEqual(argv.slice(4), ["true"], "the gate's own argv rides behind the separator");
  } finally {
    h.cleanup();
  }
});

test("#568: a marker or opt-out plan wraps nothing — the gate runs bare under an outer deny", async () => {
  const h = fixture();
  try {
    writeEgressStub(h.dir, { mode: "optout", mechanism: null, probe: {} });
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "stub the deny seam"]);
    const tip = h.commitOn();
    plantCapture(h, h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim());
    rmSync(join(h.dir, "egress-trace.jsonl"), { force: true });
    const { r } = await runSync(h, { suiteGate: { installArgv: [], testArgv: ["true"], captureArgv: [], timeoutSecs: 7 } });
    assert.equal(r.outcome, "synced", stderrOf(r));
    assert.ok(!existsSync(join(h.dir, "egress-trace.jsonl")), "the deny CLI never execs — no nested wrap");
  } finally {
    h.cleanup();
  }
});

function egressProbeFixture(scriptBody = null) {
  const dir = mkdtempSync(join(tmpdir(), "egress-probe-"));
  const wt = join(dir, "tmp", "afk-reconcile-652-probe");
  mkdirSync(wt, { recursive: true });
  if (scriptBody != null) {
    mkdirSync(join(wt, ".github", "scripts"), { recursive: true });
    writeFileSync(join(wt, ".github", "scripts", "egress-deny.mjs"), scriptBody);
  }
  return { dir, wt, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("#652 a worktree that is gone is a named fail-closed refusal, never the absent-deny path that unwraps the gate", () => {
  const f = egressProbeFixture("process.exit(2);\n");
  try {
    rmSync(f.wt, { recursive: true, force: true });
    const deny = readEgressDenyPlan(f.wt);
    assert.notEqual(deny.absent, true, "the absent path would run the gate with the deny unwrapped — a gone worktree must refuse instead");
    assert.equal(deny.spawn, true);
    assert.match(deny.error, /throwaway worktree was gone/);
    assert.ok(deny.facts.includes(`cwd ${f.wt}: gone`), `the facts name the worktree as the false one: ${deny.facts}`);
    assert.ok(deny.facts.includes(`interpreter ${process.execPath}: present`), `the facts name the live interpreter beside it: ${deny.facts}`);
    assert.match(deny.facts, /node v\d+\./, "the facts carry the node version the probe would have run under");
  } finally {
    f.done();
  }
});

test("#652 an interpreter that does not resolve is named with the worktree still present — the bare ENOENT the boundary reported", () => {
  const f = egressProbeFixture("process.stdout.write('{\"mode\":\"none\"}\\n');\n");
  try {
    const missing = join(f.dir, "no-such-interpreter", "node");
    const deny = readEgressDenyPlan(f.wt, missing);
    assert.notEqual(deny.absent, true, "the deny script is present — the probe must be attempted, not skipped");
    assert.equal(deny.spawn, true);
    assert.match(deny.error, /^ENOENT — the probe's spawn never ran a process$/, `the errno rides with the fact that no process started: ${deny.error}`);
    assert.ok(deny.facts.includes(`cwd ${f.wt}: present`), "the worktree is exonerated by name, not by inference");
    assert.ok(deny.facts.includes(`interpreter ${missing}: missing`), `the interpreter is the named false fact: ${deny.facts}`);
  } finally {
    f.done();
  }
});

test("#652 a live worktree and a live interpreter still read the plan, and the exec wrap uses the interpreter the probe used", () => {
  const f = egressProbeFixture("if (process.argv[2] === 'plan') process.stdout.write('{\"mode\":\"unshare\"}\\n');\n");
  try {
    const deny = readEgressDenyPlan(f.wt);
    assert.equal(deny.plan.mode, "unshare");
    assert.equal(deny.execPath, process.execPath, "the probe records the interpreter it ran under, so the exec wrap cannot drift from it");
  } finally {
    f.done();
  }
});

test("#652 a worktree that ships no deny CLI keeps the #568 seam's absent reading — the gate runs bare, unchanged", () => {
  const f = egressProbeFixture(null);
  try {
    assert.deepEqual(readEgressDenyPlan(f.wt), { absent: true });
  } finally {
    f.done();
  }
});
