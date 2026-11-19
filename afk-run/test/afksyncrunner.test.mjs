import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { BRANCH, greenShapeGate, fixture, runSync, greenGate } from "./afksyncrunner/afksyncrunner-kit.mjs";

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
