import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runQueue } from "../../src/afkqueue.mjs";
import { BRANCH, greenShapeGate, collector, runSync, greenProbeSandbox, syncedSuiteGate } from "./afksyncrunner-kit.mjs";
import { runSyncInChildWithGitShim, movedMainFixture, strandedFixture } from "./afksyncrunner-kit2.mjs";

test("#529 reconcileFailedFf: an unexpected throw inside the gated reconcile refuses as unknown — the host branch is left untouched", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", testArgv: [42], timeoutSecs: 5 };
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
    const gate = { gitVersion: "git version 2.39.5", testArgv: [42], timeoutSecs: 5 };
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
    mkdirSync(join(h.dir, ".github", "scripts"), { recursive: true });
    writeFileSync(join(h.dir, ".github", "scripts", "verify-local.sh"), 'd="$(dirname "$(dirname "$(pwd)")")/tmp"; for f in "$d"/*.log; do if [ -f "$f" ]; then rm -f "$f" && ln -s "$f" "$f"; fi; done\n');
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "fixture deps step"]);
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const gate = {
      gitVersion: "git version 2.39.5",
      cacheDeps: true,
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
    const r = await runQueue({ repoRoot: h.dir, run: async () => ({ iterations: [] }), gh, maxTickets: 10, gates: { gateStaging: false, shapeGate: greenShapeGate, suiteGate: syncedSuiteGate, baselineGate: { argv: ["true"], timeoutSecs: 5, targetSecs: 300 }, probeSandbox: greenProbeSandbox() }, out: outC.stream, errOut: errC.stream });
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
    const r = await runQueue({ repoRoot: h.dir, run: async () => ({ iterations: [] }), gh, maxTickets: 10, gates: { shapeGate: greenShapeGate, suiteGate: syncedSuiteGate, baselineGate: { argv: ["true"], timeoutSecs: 5, targetSecs: 300 }, probeSandbox: greenProbeSandbox() }, out: outC.stream, errOut: errC.stream });
    assert.equal(r.exitCode, 1);
    assert.match(errC.text(), /the exit merge-blocked sweep failed/, "the funnel caught the escaping sweep error");
    assert.doesNotMatch(errC.text(), /close exploded/, "the escaping write never landed in errOut");
    assert.match(outC.text(), /· stranded \d+ · bug blocked/);
    assert.match(outC.text(), /AFK queue summary/);
  } finally {
    h.cleanup();
  }
});
