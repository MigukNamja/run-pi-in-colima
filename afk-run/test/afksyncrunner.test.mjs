import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { BRANCH, greenShapeGate, makeAfksyncrunnerFixture, runSync, greenGate } from "./afksyncrunner/afksyncrunner-kit.mjs";

describe("#627 a declared-red night lands a candidate that adds no container failure, and refuses one that does", () => {
  const checkFor = (h, grown) => async ({ commit }) => { h.seen.push(commit); return { grown }; };
  const declaredSync = (h, overrides = {}) => {
    h.seen = [];
    return runSync(h, {
      suiteGate: greenGate,
      declaredRed: { baseline: { steps: ["suite"], tests: [] }, check: checkFor(h, []), ...overrides },
    });
  };

  it("lands a candidate that adds no container failure", async () => {
    const h = makeAfksyncrunnerFixture();
    try {
      const tip = h.commitOn();
      const ok = await declaredSync(h);
      assert.equal(ok.r.outcome, "synced", `stderr: ${ok.stderr}`);
      assert.deepEqual(h.seen, [tip], "the container check ran on exactly the tree that published");
      assert.match(ok.stderr, /the declared-red container check passed/);
      assert.equal(h.rev("main"), tip);
    } finally {
      h.cleanup();
    }
  });

  it("refuses a candidate whose container failure set grew", async () => {
    const h = makeAfksyncrunnerFixture();
    try {
      const base = h.rev("main");
      h.commitOn();
      const grown = ["the step comments fails now and did not at launch"];
      const worse = await declaredSync(h, { check: checkFor(h, grown) });
      assert.equal(worse.r.outcome, "refused", `stderr: ${worse.stderr}`);
      assert.equal(worse.r.kind, "container", "a grown container failure is its own refusal kind, routed by #570's classification");
      assert.equal(h.rev("main"), base, "main never moves for a tree the container reads worse than its launch");
      assert.notEqual(h.rev(BRANCH), null, "the work strands rather than publishing");
      assert.ok(worse.r.detail.includes(grown[0]), "the refusal detail must quote the container failure the check reported");
      assert.match(worse.stderr, /the container got worse than the launch's declared red/);
    } finally {
      h.cleanup();
    }
  });

  it("never lets the container comparison override a red host gate", async () => {
    const h = makeAfksyncrunnerFixture();
    try {
      const base = h.rev("main");
      h.commitOn();
      let consulted = false;
      const red = await runSync(h, {
        suiteGate: { argv: ["sh", "-c", "echo 'not ok 1 - a suite failure' >&2; exit 1"], timeoutSecs: 5 },
        shapeGate: greenShapeGate,
        declaredRed: { baseline: { steps: [], tests: [] }, check: async () => { consulted = true; return { grown: [] }; } },
      });
      assert.equal(red.r.outcome, "refused");
      assert.equal(red.r.kind, "suite", "the host gate's own refusal keeps its kind");
      assert.equal(consulted, false, "the container comparison never overrides a red host gate — it can only refuse, never authorize");
      assert.equal(h.rev("main"), base);
    } finally {
      h.cleanup();
    }
  });

  it("fails closed when the declared-red launch has no callable check", async () => {
    const h = makeAfksyncrunnerFixture();
    try {
      const base = h.rev("main");
      h.commitOn();
      const unwired = await runSync(h, { suiteGate: greenGate, declaredRed: { baseline: { steps: ["suite"], tests: [] } } });
      assert.equal(unwired.r.outcome, "refused", "a declared-red launch with no callable check fails closed, never open");
      assert.equal(unwired.r.kind, "container");
      assert.match(unwired.r.detail, /not callable/);
      assert.equal(h.rev("main"), base, "the fail-open configuration never publishes");
    } finally {
      h.cleanup();
    }
  });

  it("fails closed when the container check crashes", async () => {
    const h = makeAfksyncrunnerFixture();
    try {
      const base = h.rev("main");
      h.commitOn();
      const flaky = await runSync(h, {
        suiteGate: greenGate,
        declaredRed: { baseline: { steps: [], tests: [] }, check: async () => { throw new Error("the container vanished"); } },
      });
      assert.equal(flaky.r.outcome, "refused", "a check that cannot answer fails closed");
      assert.equal(flaky.r.kind, "container");
      assert.match(flaky.r.detail, /the container check crashed/);
      assert.equal(h.rev("main"), base);
    } finally {
      h.cleanup();
    }
  });
});

describe("ff-only happy path: the staging branch lands on main and is deleted, only after the merge", () => {
  let h, base, tip, ran;
  before(async () => {
    h = makeAfksyncrunnerFixture();
    base = h.rev("main");
    tip = h.commitOn();
    ran = await runSync(h, { suiteGate: greenGate });
  });
  after(() => h?.cleanup());

  it("fast-forwards main to the tip and deletes the branch only after the merge", () => {
    assert.notEqual(tip, base);
    assert.equal(ran.r.outcome, "synced", `stderr: ${ran.stderr}`);
    assert.equal(ran.r.deleted, true, "the resolve path deletes the staging branch after the merge landed");
    assert.equal(ran.r.kind, null);
    assert.ok(ran.r.commits >= 1);
    assert.equal(h.rev("main"), tip, "main fast-forwarded to the branch tip");
    assert.equal(h.rev(BRANCH), null, "the branch is gone");
  });

  it("tests the staging tip's tree before it publishes, never a merged tree", () => {
    assert.match(ran.stderr, /AFK sync: .*fast-forwarded into main/);
    assert.match(ran.stderr, /staging branch deleted/);
    assert.match(ran.stderr, /testing the whole tree before landing/, "the fast-forward tests the staging tip's tree before it publishes (#541)");
    assert.doesNotMatch(ran.stderr, /testing the merged tree/, "only the non-ff path tests a merged tree");
  });
});
