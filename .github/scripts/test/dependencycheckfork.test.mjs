import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { readLatest, judgeDependencyRow } from "../../../.github/scripts/dependency-check.mjs";
import { baseWorld, calls, cleanUp, runUsage, dependencySandbox, stubEnv } from "./dependencycheckharness.mjs";

const NOW_MS = Date.UTC(2026, 0, 15, 12, 0, 0);

test("#1445: a fork branch row is judged by the tip it reads, and a malformed manifest or usage is refused", () => {
  const dir = dependencySandbox();
  try {
    const row = { name: "cezar-fork", kind: "gh-branch", repo: "OWNER/FORK", branch: "vito", pin: "a".repeat(40) };
    const moved = { ok: true, version: "b".repeat(12), sha: "b".repeat(40), at: "2020-01-01T00:00:00Z" };
    assert.equal(judgeDependencyRow(row, moved, NOW_MS, 0).state, "stale", "a branch row is stale when the tip is not the pin");
    assert.equal(judgeDependencyRow(row, { ...moved, sha: "a".repeat(40), version: "a".repeat(12) }, NOW_MS, 0).state, "current");
    assert.equal(judgeDependencyRow({ ...row, pin: "not-a-version" }, { ok: true, version: "1.0.0" }, NOW_MS, 0).state, "stale");

    const world = baseWorld();
    world.reads["repos/OWNER/FORK/commits/vito"] = { body: { message: "no sha here" } };
    writeFileSync(join(dir, "world.json"), JSON.stringify(world));
    const read = readLatest({ gh: join(dir, "gh"), npm: join(dir, "npm") }, { ...row }, dir, stubEnv(dir));
    assert.equal(read.ok, false, "a commit payload without a sha is unreadable, not current");
    assert.match(read.why, /no sha/);
    assert.equal(judgeDependencyRow(row, read, NOW_MS, 0).state, "unreadable");
    assert.match(judgeDependencyRow({ name: "x", kind: "npm-latest", pin: "not-a-version" }, { ok: true, version: "1.0.0" }, NOW_MS, 0).why, /the pin is not a version/);

    const refusals = [[["--nope"], /unknown argument --nope/], [["--soak-hours", "-1"], /bad value for --soak-hours/], [["--soak-hours", "soon"], /bad value for --soak-hours/], [["--now", "abc"], /bad value for --now/], [["--repo"], /--repo needs a value/], [["--repo", "--dry-run"], /--repo needs a value/]];
    for (const [args, why] of refusals) {
      const usage = runUsage(dir, args);
      assert.equal(usage.status, 2, `${args.join(" ")} is a usage error, not a crash`);
      assert.match(usage.stderr, why, "a refusal names the argument it refused — exit 2 alone passed #2106's --repo case on a live gh call");
    }
  } finally {
    cleanUp(dir);
  }
});
