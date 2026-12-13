/**
 * Seam: the end-of-run landing (#824) — a dirty host at startup skips the land and the night keeps building, a parked
 * landing refuses while a run holds the lock, and the landing flag is on unless explicitly turned off.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, fakeGh, fakeRun, runQ, greenGate, greenShapeGate, greenDeepGate } from "./afkqueue-helpers.mjs";
import { landParked, parkStrand } from "../../src/afkparked.mjs";

async function withFlag(fn) {
  process.env.AFK_GATE_STAGING = "1";
  try {
    return await fn();
  } finally {
    const saved = process.env.AFK_GATE_STAGING;
    if (saved === undefined) delete process.env.AFK_GATE_STAGING;
    else process.env.AFK_GATE_STAGING = saved;
  }
}

test("#824 a dirty host at startup skips the land of a leftover strand and the night keeps building on staging", async () => {
  const h = fixture();
  try {
    h.commitStaging("#800: left over");
    writeFileSync(join(h.dir, "base.txt"), "uncommitted\n");
    const gh = fakeGh({ issues: [{ number: 801, title: "one" }] });
    const prompts = [];
    const base = h.rev("main");
    const run = fakeRun(h, [() => {
      h.commitStaging("#801: first");
      writeFileSync(join(h.dir, "base.txt"), "uncommitted\n");
    }], prompts);
    const { r, err } = await withFlag(() => runQ(h, { gh, run }));
    assert.equal(prompts.length, 1, `the session ran: ${err}`);
    assert.match(err, /host tree is dirty at startup, so the land of afk\/staging is skipped/);
    assert.match(err, /uncommitted changes in this clone/, "the end landing met the dirty host and refused");
    assert.doesNotMatch(r.stopReason, /sync refused/);
    assert.equal(h.rev("main"), base, "nothing reached main while the host stayed dirty");
    assert.notEqual(h.rev("afk/staging"), null, "the strand and the new work stay on staging");
  } finally {
    h.cleanup();
  }
});

test("#824 a parked landing refuses while an AFK run holds the single-flight lock and moves no ref", async () => {
  const h = fixture();
  try {
    h.git(["add", ".gitignore"]);
    h.git(["commit", "-q", "-m", "track the ignore file"]);
    h.commitStagingAt("src/parked.mjs", "#710: parked work", "export const p = 1;\n");
    assert.equal(parkStrand({ root: h.dir, ticket: 710, kind: "capability" }).parked, true);
    const lock = join(h.dir, ".sandcastle", "afk.lock");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "holder.json"), JSON.stringify({ hostname: "x", pid: 1 }));
    const before = h.rev("main");
    const syncArgs = { suiteGate: greenGate, shapeGate: greenShapeGate, deepGate: greenDeepGate, out: { write() {} } };
    const res = await landParked({ root: h.dir, ticket: 710, syncArgs });
    assert.equal(res.outcome, "refused");
    assert.equal(res.kind, "preflight");
    assert.match(res.detail, /never mid-run/);
    assert.equal(h.rev("main"), before);
    assert.notEqual(h.rev("afk/parked/710"), null);
    const end = await landParked({ root: h.dir, ticket: 710, syncArgs: { ...syncArgs, endOfRun: true } });
    assert.doesNotMatch(String(end.detail ?? ""), /never mid-run/, "the end-of-run caller passes the guard");
  } finally {
    h.cleanup();
  }
});
