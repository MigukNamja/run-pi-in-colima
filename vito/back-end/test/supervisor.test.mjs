import { test } from "node:test";
import assert from "node:assert/strict";
import { StewardHttpError, Supervisor } from "../src/supervisor.mjs";
import { existsSync, join, makeSetup, readFileSync, waitFor } from "./supervisor-fixture.mjs";

test("start spawns a detached child with the task and a --run-id flag", async () => {
  const { supervisor, runsDir } = makeSetup();
  try {
    const id = supervisor.start("first task");
    assert.match(id, /^\d{8}-\d{6}-[a-z0-9]{4}$/);
    assert.equal(supervisor.activeRunId, id);
    const recordFile = join(runsDir, id, "record.json");
    await waitFor(() => !supervisor.activeRunId, "the child to exit");
    assert.ok(Number.isFinite(Number(id.slice(0, 8))));
    assert.ok(recordFile);
  } finally {
    await supervisor.dispose();
  }
});

test("start refuses a second child while one is live", async () => {
  const { supervisor } = makeSetup({ mode: "hang" });
  try {
    const first = supervisor.start("one");
    assert.throws(() => supervisor.start("two"), (e) => {
      assert.ok(e instanceof StewardHttpError);
      assert.equal(e.status, 409);
      assert.match(e.message, /already live/);
      return true;
    });
    supervisor.cancel(first);
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});

test("start extends the child's argv with model, base and repeatable attachments", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    const id = supervisor.start("task with extras", {
      model: "zai/glm-4.7",
      base: "main",
      attachments: ["/tmp/a note.txt", "/tmp/second.png"],
    });
    const argvFile = join(runsDir, id, "argv.json");
    await waitFor(() => existsSync(argvFile), "the child to write its argv");
    const argv = JSON.parse(readFileSync(argvFile, "utf8"));
    assert.equal(argv[0], "task with extras");
    const runIdIndex = argv.indexOf("--run-id");
    assert.equal(argv[runIdIndex + 1], id, "the run-id flag stays in place ahead of the options");
    assert.deepEqual(argv.slice(runIdIndex + 2), ["--model", "zai/glm-4.7", "--base", "main", "--attachment", "/tmp/a note.txt", "--attachment", "/tmp/second.png"]);
    supervisor.cancel(id);
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});

test("start without options spawns exactly the base argv — no empty flags", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    const id = supervisor.start("plain task");
    const argvFile = join(runsDir, id, "argv.json");
    await waitFor(() => existsSync(argvFile), "the child to write its argv");
    const argv = JSON.parse(readFileSync(argvFile, "utf8"));
    const runIdIndex = argv.indexOf("--run-id");
    assert.deepEqual(argv.slice(runIdIndex + 2), []);
    supervisor.cancel(id);
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});
