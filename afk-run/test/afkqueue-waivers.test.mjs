/**
 * probe waivers: a valid waiver excuses the container-only failure, an expired or malformed one refuses at read time, a host failure is never excusable
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseWaivers, probeHostWaiverRefusals, fixture, fakeGh,
  fakeRun, runQ, redGate, PROBE_RED_OUTPUT,
  localExecProbeSandbox, probeRecordOf, probeArtifactOf,
} from "./afkqueue-helpers.mjs";

test("#602 green-modulo-waivers: a valid waiver excuses the container-only failure, the report names it, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    writeFileSync(
      join(h.dir, "probe-waivers.json"),
      JSON.stringify({ waivers: [{ step: "workflows", reason: "the image baked before actionlint was pinned — tracked under #612", ticket: 612, expiry: "2099-12-31" }] }, null, 2) + "\n",
    );
    const { r, err } = await runQ(h, {
      gh,
      baselineGate: { argv: ["sh", "-c", "printf '== workflows\\n   PASS workflows\\n== suite\\n   PASS suite\\n'"], timeoutSecs: 5, targetSecs: 300 },
      probeGate: {
        argv: ["sh", "-c", "printf '== workflows\\n   FAIL workflows — the step cannot run here: install actionlint: go install github.com/rhysd/actionlint/cmd/actionlint@latest\\n== suite\\n   PASS suite\\ncontract group: PASS — 2 cross-domain pins\\n'; exit 1"],
        timeoutSecs: 5,
      },
      probeSandbox: localExecProbeSandbox(h.dir),
      run: async (args) => {
        prompts.push(args.prompt);
        return { iterations: [{ sessionId: "s1" }] };
      },
    });
    assert.equal(r.exitCode, 0, "green-modulo-waivers proceeds");
    assert.equal(prompts.length, 1, "the night starts only once every unwaivered step is green");
    assert.match(err, /^==> AFK probe: [0-9a-f]{12} · green-modulo-waivers · \d+s · waived: workflows$/m, "the one line names each consumed waiver");
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "green-modulo-waivers");
    assert.deepEqual(rec.waivers.consumed, [{ index: 0, step: "workflows", reason: "the image baked before actionlint was pinned — tracked under #612", ticket: 612, expiry: "2099-12-31", outcome: "capability" }]);
    assert.deepEqual(rec.failing, [], "nothing is unwaivered");
    const artifact = probeArtifactOf(h);
    assert.match(artifact, /verdict: `green-modulo-waivers@container-linux`/);
    assert.match(artifact, /- `workflows` \(capability\) — the image baked before actionlint was pinned — tracked under #612 \(#612, expires 2099-12-31\)/, "the report names the consumed waiver's reason, ticket and expiry");
  } finally {
    h.cleanup();
  }
});

test("#602 an expired waiver is refused at read time and the step's failure counts as red", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh();
    const prompts = [];
    writeFileSync(
      join(h.dir, "probe-waivers.json"),
      JSON.stringify({ waivers: [{ step: "suite", reason: "stale", ticket: 600, expiry: "2020-01-01" }] }, null, 2) + "\n",
    );
    const { r, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      probeSandbox: async () => ({
        exec: async (command, { onLine } = {}) => {
          if (onLine) for (const line of PROBE_RED_OUTPUT.split("\n")) onLine(line);
          return { stdout: "", stderr: "", exitCode: 1 };
        },
        close: async () => ({}),
      }),
      run: fakeRun(h, [], prompts),
    });
    assert.equal(r.exitCode, 1, "an expired waiver is not honored — the failure counts");
    assert.equal(r.stopReason, "probe-red repair refused (suite) — nothing published; the refusal is on issue #400");
    assert.equal(prompts.length, 1, "the refusal spends the one probe-red repair run — never a ticket session");
    assert.match(prompts[0], /AFK probe-red repair session/);
    assert.match(err, /the waiver file refused 1 entry: suite \(expired 2020-01-01 \(today \d{4}-\d{2}-\d{2}\)\) — refused waivers are not honored/);
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "red");
    assert.deepEqual(rec.waivers.refusals, [{ index: 0, step: "suite", why: `expired 2020-01-01 (today ${new Date().toISOString().slice(0, 10)})` }]);
    assert.equal(rec.waivers.available, 0, "the refused entry never reaches the waiver pool");
  } finally {
    h.cleanup();
  }
});

test("#602 a waiver missing a required field is refused at read time", () => {
  const missing = parseWaivers(JSON.stringify({ waivers: [{ step: "workflows", reason: "no ticket", expiry: "2099-01-01" }] }));
  assert.deepEqual(missing.waivers, []);
  assert.deepEqual(missing.refusals, [{ index: 0, step: "workflows", why: "missing ticket" }]);

  const malformed = parseWaivers("{ not json");
  assert.deepEqual(malformed.waivers, []);
  assert.match(malformed.refusals[0].why, /not valid JSON/);

  const noArray = parseWaivers(JSON.stringify({ waiver: [] }));
  assert.match(noArray.refusals[0].why, /no waivers\[\] array/);

  const badTicket = parseWaivers(JSON.stringify({ waivers: [{ step: "suite", reason: "r", ticket: "612", expiry: "2099-01-01" }] }));
  assert.match(badTicket.refusals[0].why, /not a positive integer/);

  const good = parseWaivers(JSON.stringify({ waivers: [{ step: "suite", reason: "r", ticket: 612, expiry: "2099-01-01" }] }));
  assert.equal(good.refusals.length, 0);
  assert.equal(good.waivers.length, 1);
});

test("#602 a waiver excusing a host failure is itself a refusal — waivers are container-only", () => {
  const hostCensus = { suite: { outcome: "fail", install: null }, deps: { outcome: "pass", install: null } };
  const { waivers, refusals } = probeHostWaiverRefusals(
    [{ index: 0, step: "suite", reason: "r", ticket: 1, expiry: "2099-01-01" }, { index: 1, step: "deps", reason: "r", ticket: 2, expiry: "2099-01-01" }],
    hostCensus,
  );
  assert.deepEqual(waivers, [{ index: 1, step: "deps", reason: "r", ticket: 2, expiry: "2099-01-01" }], "the host-passing step's waiver stands");
  assert.deepEqual(refusals, [{ index: 0, step: "suite", why: "excuses a host failure (host census: fail) — waivers are container-only" }]);
});
