/**
 * a ticket that exhausts its attempts fails alone: the queue moves on to the next ticket and the run ends clean (#715)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, fakeGh, runQ } from "./afkqueue-helpers.mjs";

test("#715 a ticket that exhausts its attempts fails alone — the queue moves on and the run ends clean", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = async () => {
      throw new Error("session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(err, /retrying the same ticket \(attempt 3 of 3\)/);
    assert.match(err, /on #483 — it stays open; the queue moves on/);
    assert.doesNotMatch(out, /made no progress/);
  } finally {
    h.cleanup();
  }
});

test("#715 a ticket that exhausts its attempts is not picked again — the next ticket lands and the run ends clean", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }, { number: 484, title: "b" }] });
    let calls = 0;
    const run = async () => {
      calls++;
      if (calls <= 3) throw new Error("session exploded");
      h.commitStaging("#484: the work");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 1 });
    assert.equal(calls, 4, "three attempts on #483, one on #484, nothing re-picked");
    assert.match(err, /on #483 — it stays open; the queue moves on/);
    assert.doesNotMatch(out, /made no progress/);
  } finally {
    h.cleanup();
  }
});
