/**
 * capability reds: a host missing a tool and a broken container hand over ready-for-human — no repair issue, no spent session
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fixture, fakeGh, runQ, redGate,
  baselineRecordOf,
} from "./afkqueue-helpers.mjs";

test("#601 a host missing a tool is red-capability with the install line — never red-suite — and hands over as ready-for-human", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
      baselineGate: {
        argv: ["sh", "-c", "printf '== secrets\\n   FAIL secrets — the step cannot run here: install gitleaks: brew install gitleaks\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "host baseline red-capability — no ticket session starts until the repair path has run");
    assert.equal(ran, false);
    assert.match(err, /==> AFK baseline: [0-9a-f]{12} · red-capability · \d+s · host · secrets cannot run here: install gitleaks: brew install gitleaks/);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "red-capability");
    assert.deepEqual(rec.failing, { step: "secrets", domain: null, install: "install gitleaks: brew install gitleaks", actor: "host" });
    assert.deepEqual(rec.census, { secrets: { outcome: "capability", install: "install gitleaks: brew install gitleaks" } });
    const create = gh.creates[0];
    assert.ok(create);
    assert.match(create.title, / — capability$/);
    assert.deepEqual(create.labels, ["ready-for-human"], "a host tool gap is not session-repairable (#570's routing)");
    assert.equal(gh.creates.length, 1, "a red-capability baseline files nothing agent-actionable — no repair issue, no repair run");
  } finally {
    h.cleanup();
  }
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

test("#614 a broken container is red-capability naming the canary step and the container actor — the canary's verdict files no repair issue and never a spent session", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
      baselineGate: brokenContainerGate,
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "host baseline red-capability — no ticket session starts until the repair path has run");
    assert.equal(ran, false, "a capability refusal never spends a session");
    assert.match(
      err,
      /==> AFK baseline: [0-9a-f]{12} · red-capability · \d+s · container · canary cannot run here: install a container environment/,
      "the capability line names the container actor and the canary step",
    );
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
    const create = gh.creates[0];
    assert.ok(create);
    assert.match(create.title, / — capability$/);
    assert.deepEqual(create.labels, ["ready-for-human"], "a broken container is not session-repairable (#570's routing)");
    assert.match(create.body, /container · canary cannot run here: install a container environment/, "the strand bug carries the container actor and the canary step");
    assert.equal(gh.creates.length, 1, "the container case files the same single ready-for-human capability bug — no repair issue, no repair run");
  } finally {
    h.cleanup();
  }
});
