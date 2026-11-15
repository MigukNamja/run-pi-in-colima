import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents } from "../src/events.mjs";
import { runRecordPath } from "../src/run-record.mjs";
import { PI_LINES } from "./spawn-one-fixture.mjs";
import { fullRun } from "./spawn-one-scenario.mjs";

test("a full run appends every pi line to the event log in order", async () => {
  const { runsDir, runId } = await fullRun();
  const events = readEvents(join(runsDir, runId, "events.ndjson"));
  assert.deepEqual(
    events.map((e) => e.seq),
    [1, 2],
  );
  assert.equal(JSON.parse(events[0].line).type, "session");
  assert.equal(events[1].line, PI_LINES[1]);
});

test("a full run captures the newest pi session file next to the record", async () => {
  const { record, runsDir, runId } = await fullRun();
  assert.equal(record.session, join(runsDir, runId, "session.jsonl"));
  assert.equal(readFileSync(record.session, "utf8"), PI_LINES.join("\n") + "\n");
});

test("a full run with --close preserves the worktree on the claimed branch and keeps the container", async () => {
  const { record, handle, stops } = await fullRun();
  assert.match(record.worktree, /\.sandcastle[\/\\]worktrees[\/\\]vito-20261108-181530-ab12$/);
  assert.ok(existsSync(record.worktree), "close preserves the worktree when pi left session files");
  assert.ok(handle.calls.some((c) => c.close), "provider close must run before worktree disposition");
  assert.deepEqual(stops, [], "close: true means keep the container, so stop is not called");
  const checkedOut = execFileSync("git", ["-C", record.worktree, "rev-parse", "--abbrev-ref", "HEAD"]).toString().trim();
  assert.equal(checkedOut, record.branch);
});

test("a full run prints the record path and the final status, leaving no tmp residue", async () => {
  const { out, runsDir, runId } = await fullRun();
  assert.ok(out.text.includes(`record: ${runRecordPath(runsDir, runId)}`));
  assert.ok(out.text.includes('"status": "done"'));
  assert.ok(existsSync(runRecordPath(runsDir, runId)));
  assert.equal(existsSync(`${runRecordPath(runsDir, runId)}.tmp`), false);
});
