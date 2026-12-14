/**
 * capability reds: a host missing a tool and a broken container hand over ready-for-human — no repair issue, no spent session
 */
import { describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import {
  fixture, fakeGh, runQ, redGate,
  baselineRecordOf,
} from "./afkqueue-helpers.mjs";

describe("#601 a host missing a tool is red-capability with the install line — never red-suite — and hands over as ready-for-human", () => {
  let h, gh, ranSession, ran;
  before(async () => {
    h = fixture();
    h.commitStaging("#7: stranded work");
    gh = fakeGh();
    ranSession = false;
    const outcome = await runQ(h, {
      gh,
      suiteGate: redGate,
      run: async () => {
        ranSession = true;
        return { iterations: [] };
      },
      baselineGate: {
        argv: ["sh", "-c", "printf '== secrets\\n   FAIL secrets — the step cannot run here: install gitleaks: brew install gitleaks\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    ran = outcome;
  });
  after(() => h?.cleanup());

  it("stops the night before any session", () => {
    assert.equal(ran.r.exitCode, 1);
    assert.equal(ran.r.stopReason, "host baseline red-capability — no ticket session starts until the repair path has run");
    assert.equal(ranSession, false);
  });

  it("names the install line on the baseline line", () => {
    assert.match(ran.err, /==> AFK baseline: [0-9a-f]{12} · red-capability · \d+s · host · secrets cannot run here: install gitleaks: brew install gitleaks/);
  });

  it("records the capability verdict with its census", () => {
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "red-capability");
    assert.deepEqual(rec.failing, { step: "secrets", domain: null, install: "install gitleaks: brew install gitleaks", actor: "host" });
    assert.deepEqual(rec.census, { secrets: { outcome: "capability", install: "install gitleaks: brew install gitleaks" } });
  });

  it("files exactly one ready-for-human capability bug", () => {
    const create = gh.creates[0];
    assert.ok(create);
    assert.match(create.title, / — capability$/);
    assert.deepEqual(create.labels, ["ready-for-human"], "a host tool gap is not session-repairable (#570's routing)");
    assert.equal(gh.creates.length, 1, "a red-capability baseline files nothing agent-actionable — no repair issue, no repair run");
  });
});

const brokenContainerGate = {
  argv: [
    "sh",
    "-c",
    "printf '== suite\\n   scope all domains (--all)\\n== canary\\n   FAIL canary — the step cannot run here: install a container environment that can run the suites (rebuild the image: bin/afk.sh) — tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1)\\n'; exit 1",
  ],
  timeoutSecs: 5,
  targetSecs: 300,
};

describe("#614 a broken container is red-capability naming the canary step and the container actor", () => {
  let h, gh, ranSession, ran;
  before(async () => {
    h = fixture();
    h.commitStaging("#7: stranded work");
    gh = fakeGh();
    ranSession = false;
    const outcome = await runQ(h, {
      gh,
      suiteGate: redGate,
      run: async () => {
        ranSession = true;
        return { iterations: [] };
      },
      baselineGate: brokenContainerGate,
    });
    ran = outcome;
  });
  after(() => h?.cleanup());

  it("stops the night without spending a session", () => {
    assert.equal(ran.r.exitCode, 1);
    assert.equal(ran.r.stopReason, "host baseline red-capability — no ticket session starts until the repair path has run");
    assert.equal(ranSession, false, "a capability refusal never spends a session");
  });

  it("names the container actor and the canary step on the baseline line", () => {
    assert.match(
      ran.err,
      /==> AFK baseline: [0-9a-f]{12} · red-capability · \d+s · container · canary cannot run here: install a container environment/,
      "the capability line names the container actor and the canary step",
    );
  });

  it("records the canary capability verdict with its census", () => {
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "red-capability");
    assert.deepEqual(rec.failing, {
      step: "canary",
      domain: null,
      install: "install a container environment that can run the suites (rebuild the image: bin/afk.sh) — tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1)",
      actor: "container",
    });
    assert.deepEqual(rec.census, {
      suite: { outcome: "not-run", install: null },
      canary: {
        outcome: "capability",
        install: "install a container environment that can run the suites (rebuild the image: bin/afk.sh) — tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1)",
      },
    });
  });

  it("files the same single ready-for-human capability bug", () => {
    const create = gh.creates[0];
    assert.ok(create);
    assert.match(create.title, / — capability$/);
    assert.deepEqual(create.labels, ["ready-for-human"], "a broken container is not session-repairable (#570's routing)");
    assert.match(create.body, /container · canary cannot run here: install a container environment/, "the strand bug carries the container actor and the canary step");
    assert.equal(gh.creates.length, 1, "the container case files the same single ready-for-human capability bug — no repair issue, no repair run");
  });
});
