import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, greenShapeGate, redShapeGate, skipShapeGate, makeAfksyncrunnerFixture, runSync, greenGate } from "./afksyncrunner-kit.mjs";

test("the shape gate judges only the branch's own changes: over a moved main, the base is the merge-base, never main's new tip", async () => {
  const h = makeAfksyncrunnerFixture();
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

describe("a red shape gate refuses before the landing: kind shape, main untouched, the branch kept, the findings and the re-run command in the guide", () => {
  let h, tip, mainBefore, ran;
  before(async () => {
    h = makeAfksyncrunnerFixture();
    tip = h.commitOn();
    mainBefore = h.rev("main");
    ran = await runSync(h, { shapeGate: redShapeGate });
  });
  after(() => h?.cleanup());

  it("refuses with kind shape, main untouched and the branch kept", () => {
    assert.equal(ran.r.outcome, "refused");
    assert.equal(ran.r.kind, "shape");
    assert.equal(ran.r.deleted, false);
    assert.equal(h.rev("main"), mainBefore, "host HEAD unchanged — nothing reached main");
    assert.equal(h.rev(BRANCH), tip, "the commits stay on the staging branch");
  });

  it("carries the findings and the strict re-run command in the guide", () => {
    assert.match(ran.stderr, /commits are safe on staging/);
    assert.match(ran.stderr, /CRITICAL src\/hotspot\.mjs:12 fn_runsPostRefusal CCN 25/, "repowise's own finding lines reach the guide");
    assert.match(ran.stderr, /introduces or worsens a code-shape finding at high severity or above/);
    assert.match(ran.stderr, /VERIFY_BASE=\$\(git merge-base main afk\/staging\) VERIFY_HEAD=afk\/staging bash \.github\/scripts\/verify-local\.sh --only health --strict/, "the exact re-run command — the strict form");
    assert.match(ran.stderr, /Fix the finding in the change and commit to afk\/staging/);
    assert.match(ran.r.detail, /CRITICAL src\/hotspot\.mjs:12/, "the captured output is the refusal detail the merge-blocked bug carries");
  });
});

test("a green shape gate lands: no shape line, the ordinary landing output", async () => {
  const h = makeAfksyncrunnerFixture();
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
  const h = makeAfksyncrunnerFixture();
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
  const h = makeAfksyncrunnerFixture();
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
