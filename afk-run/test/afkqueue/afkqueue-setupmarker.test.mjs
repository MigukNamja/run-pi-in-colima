/**
 * the setup marker's lifecycle: status-unavailable named, stale markers removed, rejection lines sanitized, the rules pointer to the outcome
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  buildTicketPrompt, fixture, fakeGh, runQ,
  capturingRun, writeStatus,
} from "./afkqueue-helpers.mjs";

test("#508 setup: no marker is an explicit status-unavailable line, never silence", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => h.commitStaging("#508: work") });
    const { out } = await runQ(h, { gh, run });
    assert.match(out, /AFK setup: status unavailable — the sandbox recorded no install outcome\n/);
  } finally {
    h.cleanup();
  }
});

test("#508 setup: a stale marker from a prior session is removed before the run and never reported as this session's", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "outbox"), { recursive: true });
    writeStatus(h, "ok in 1s\n");
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => h.commitStaging("#508: work") });
    const { out } = await runQ(h, { gh, run });
    assert.doesNotMatch(out, /ok in 1s/, "the previous session's line is gone");
    assert.match(out, /AFK setup: status unavailable/, "this session wrote nothing, so the report says so");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: a rejected run() still surfaces the marker, and the marker is one sanitized line", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({
      handler: () => {
        writeStatus(h, "failed after 41s: npm error network\n");
      },
      rejected: new Error("sandbox exploded"),
    });
    const { r, out } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, "a rejected run fails its ticket; the queue moves on (#715)");
    assert.match(out, /AFK setup: failed after 41s: npm error network\n/, "a run() rejection must not swallow the marker");

    const run2 = capturingRun({ handler: () => {
      writeStatus(h, "ok in \u000762s\nsecond line\n");
      h.commitStaging("#508: work");
    } });
    const second = await runQ(h, { gh: fakeGh({ issues: [{ number: 509, title: "t" }] }), run: run2 });
    assert.match(second.out, /AFK setup: ok in 62s\n/, "first line only, control characters stripped");
    assert.doesNotMatch(second.out, /second line/);

    const run3 = capturingRun({ handler: () => {
      writeStatus(h, `${"x".repeat(300)}\n`);
      h.commitStaging("#508: work");
    } });
    const third = await runQ(h, { gh: fakeGh({ issues: [{ number: 510, title: "t" }] }), run: run3 });
    const reported = third.out.split("\n").find((l) => l.startsWith("AFK setup: "));
    assert.ok(reported.length <= "AFK setup: ".length + 200, "the reported line is length-capped");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: the session rules tell the agent where the provisioning outcome lives", () => {
  const p = buildTicketPrompt({ issue: { number: 508, title: "t", body: "b" } });
  assert.match(p, /read `\/home\/agent\/outbox\/setup-status\.txt` for the provisioning outcome/);
  assert.match(p, /a missing dependency tree is the environment, not your commit/);
});
