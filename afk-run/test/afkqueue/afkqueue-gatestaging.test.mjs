/**
 * Seam: afkqueue's per-session boundary behind AFK_GATE_STAGING (#823) — with
 * the flag on a session is gated as a candidate over the pinned main, so a
 * dirty host tree or a moved main never stops the night; the one end landing
 * runs from the exit funnel.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, fakeGh, fakeRun, runQ } from "./afkqueue-helpers.mjs";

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

test("#823 flag on: a dirty host tree mid-run stops no session; only the end landing meets it", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 801, title: "one" }, { number: 802, title: "two" }] });
    const prompts = [];
    const base = h.rev("main");
    const seen = [];
    const run = fakeRun(h, [
      () => {
        h.commitStaging("#801: first");
      },
      () => {
        seen.push(h.rev("main"));
        h.commitStaging("#802: second");
        writeFileSync(join(h.dir, "base.txt"), "uncommitted\n");
      },
    ], prompts);
    const { r, err } = await withFlag(() => runQ(h, { gh, run }));
    assert.equal(prompts.length, 2, `both sessions ran: ${err}`);
    assert.equal(seen[0], base, "the first session's gate did not move main");
    assert.equal(r.summary.landed, 2, "both sessions were gated and counted");
    assert.match(err, /uncommitted changes in this clone/, "only the end landing met the dirty host");
    assert.equal(h.rev("main"), base);
    assert.notEqual(h.rev("afk/staging"), null, "everything stays on staging");
    assert.equal((err.match(/uncommitted changes in this clone/g) ?? []).length, 1, "the preflight refused once, at the end");
  } finally {
    h.cleanup();
  }
});

test("#823 flag on: a clean host lands the staged stack from the exit funnel", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 801, title: "one" }] });
    const run = fakeRun(h, [() => h.commitStaging("#801: first")], []);
    const base = h.rev("main");
    const { r, err } = await withFlag(() => runQ(h, { gh, run }));
    assert.equal(r.exitCode, 0, err);
    assert.notEqual(h.rev("main"), base);
    const log = spawnSync("git", ["-C", h.dir, "log", "-1", "--format=%s", "main"], { encoding: "utf8" }).stdout;
    assert.match(log, /#801: first/);
  } finally {
    h.cleanup();
  }
});
