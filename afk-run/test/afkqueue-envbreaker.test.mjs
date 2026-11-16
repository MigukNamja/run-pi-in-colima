/**
 * a run where every session dies the same way stops after the first session of a second ticket, not after nine (#720)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, fakeGh, runQ } from "./afkqueue-helpers.mjs";

test("#720 the same rejection across two tickets with no landing stops the run on the fourth session", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }, { number: 484, title: "b" }, { number: 485, title: "c" }] });
    let calls = 0;
    const run = async () => {
      calls++;
      throw new Error("sandbox rejected the session");
    };
    const { r, out } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.equal(calls, 4);
    assert.match(out, /4 sessions in a row across 2 tickets failed the same way/);
  } finally {
    h.cleanup();
  }
});

test("#720 differing rejections keep the per-ticket budget", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }, { number: 484, title: "b" }] });
    let calls = 0;
    const run = async () => {
      calls++;
      throw new Error(`failure kind ${String.fromCharCode(96 + calls)}`);
    };
    const { r, out } = await runQ(h, { gh, run });
    assert.equal(calls, 6);
    assert.doesNotMatch(out, /failed the same way/);
    assert.equal(r.exitCode, 0);
  } finally {
    h.cleanup();
  }
});
