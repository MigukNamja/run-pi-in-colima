/**
 * repair budget across boundaries: the chooser counts a landed repair as landed, a gate that cannot run spends no session, escalations update the strand bug
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  runQ,
} from "./afkqueue-helpers.mjs";

test("#426 chooser: the boundary refusal's one repair session, once it lands, counts as landed and the invocation continues to its natural end", async () => {
  const h = fixture();
  try {
    const markerGate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["bash", "-c", "test -f repair-marker"], timeoutSecs: 5 };
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
      () => {
        h.git(["checkout", "-q", BRANCH]);
        h.git(["merge", "main", "-m", "repair: merge main into staging"]);
        writeFileSync(join(h.dir, "repair-marker"), "green\n");
        h.git(["add", "-A"]);
        h.git(["commit", "-q", "-m", "repair: the marker turns the merged-tree suite green"]);
        h.git(["checkout", "-q", "main"]);
      },
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: markerGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "a landed repair session counts as landed, never absorbed");
    assert.equal(prompts.length, 2, "the refusal's repair session ran, then the invocation ended naturally");
    assert.match(prompts[0], /Ticket #260/);
    assert.match(prompts[1], /refusal kind: suite/, "the chooser's repair row names the refusal itself as the aim");
    assert.doesNotMatch(prompts[1], /merge-blocked bug #/, "the chooser's repair row carries no bug number");
    assert.match(err, /repair session 1 of 2 is bought for it this strand/);
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the repaired strand closes its ticket at the landing");
    assert.equal(h.rev(BRANCH), null, "the landing deletes the staging branch");
    assert.match(out, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#570 a startup boundary whose gate cannot run on this host refuses without spending a session — one battery, then stop", async () => {
  const h = fixture();
  try {
    h.commitStaging("#570: a stranded landing");
    const tip = h.rev(BRANCH);
    const gh = fakeGh({ issues: [{ number: 571, title: "a ticket that must not be picked" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", "printf '%s\\n' '   FAIL workflows — the step cannot run here: install actionlint: brew install actionlint' >&2; exit 1"],
      timeoutSecs: 5,
    };
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 1);
    assert.equal(prompts.length, 0, "a host short a tool is not something a session can repair — no absorb, no ticket");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(capability\) at startup/, "the stop names the startup boundary, not a wasted session");
    assert.match(err, /not something a session can repair/);
    assert.equal(h.rev(BRANCH), tip, "the strand is untouched");
    const filed = gh.creates.find((c) => /AFK cannot merge/.test(c.title ?? ""));
    assert.ok(filed, "the strand is reported so the human has a tracked repair");
    assert.ok((filed.labels ?? []).includes("ready-for-human"), "and it is a human's repair, not an agent's");
  } finally {
    h.cleanup();
  }
});

describe("#300 escalation: a successful absorb plus a later unrelated refusal updates the bug without consuming repair budget", () => {
  let h, gh, prompts, out, ran;
  before(async () => {
    h = fixture();
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const orphan = "ab".repeat(20);
    gh = fakeGh({
      issues: [
        { number: 260, title: "the fresh ticket" },
        { number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\\nrefs: #300\\nrepair attempts failed: 1`, labels: ["ready-for-agent"] },
      ],
    });
    prompts = [];
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const run = fakeRun(h, [
      () => {
        h.absorbResolved();
        gate.gitVersion = "git version 2.30.0";
      },
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
    ], prompts);
    const outcome = await runQ(h, { gh, run, suiteGate: gate });
    ran = outcome.r;
    out = outcome.out;
  });
  after(() => h?.cleanup());

  it("absorbs the strand and spends no repair budget", () => {
    assert.equal(ran.exitCode, 1);
    assert.deepEqual(ran.summary, { landed: 0, skipped: 0, absorbed: 1, failed: 1 }, "the absorb succeeded and consumed no budget; the capability refusal is the one failure");
    assert.equal(prompts.length, 2, "the absorb ran, then the ticket — no repair session");
    assert.match(prompts[0], /absorb session/);
    assert.match(prompts[1], /Ticket #260/);
  });

  it("closes the absorbed ticket and leaves the bug open", () => {
    assert.deepEqual(gh.closes.map((c) => c.number), [300], "the absorbed strand's ticket closes; the bug stays open");
    assert.ok(!gh.comments.some((c) => /Two consecutive repair attempts/.test(c.body)), "no runbook — a successful absorb is not a failed repair");
    assert.ok(!gh.edits.some((e) => e.addLabel), "no relabel — the counter stayed at its genuine value");
  });

  it("reports the new strand on the open bug without moving the counter", () => {
    assert.ok(gh.comments.some((c) => c.number === 420 && /The strand persists/.test(c.body)), "the new strand is still reported on the open bug");
    const section = gh.edits.find((e) => e.number === 420 && e.body);
    assert.ok(section, "the bug body records the new strand");
    assert.match(section.body, /repair attempts failed: 1/);
    assert.doesNotMatch(section.body, /repair attempts failed: 2/);
  });

  it("names the bug update in the summary", () => {
    assert.match(out, /landed 0 · skipped 0 · absorbed 1 · failed 1 · stranded 1 · bug #420 updated · stop: sync refused \(capability\)/);
  });
});
