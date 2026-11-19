import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runQueue } from "../../src/afkqueue.mjs";
import { BRANCH, greenShapeGate, fixture, collector, runSync, greenProbeSandbox, syncedSuiteGate } from "./afksyncrunner-kit.mjs";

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
