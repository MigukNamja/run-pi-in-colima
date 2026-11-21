import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, fakeGh, runQ } from "./afkqueue-helpers.mjs";

const raw = (obj) => ({ type: "raw", line: JSON.stringify(obj), iteration: 1, timestamp: new Date() });
const start = (command) => raw({ type: "tool_execution_start", toolCallId: "c", toolName: "bash", args: { command } });
const SECRET = `ghp_${"Z".repeat(36)}`;

async function runWith({ flag, commands }) {
  const h = fixture();
  const before = process.env.AFK_CALL_INVENTORY;
  if (flag === undefined) delete process.env.AFK_CALL_INVENTORY;
  else process.env.AFK_CALL_INVENTORY = flag;
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    const run = async ({ logging }) => {
      for (const command of commands) logging.onAgentStreamEvent(start(command));
      h.commitStaging("#1: the work");
      return { iterations: [{ sessionId: "s1" }] };
    };
    await runQ(h, { gh, run, unreviewed: true, sessionRetries: 0 });
    const file = join(h.dir, ".sandcastle", "logs", "call-inventory.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : null;
  } finally {
    if (before === undefined) delete process.env.AFK_CALL_INVENTORY;
    else process.env.AFK_CALL_INVENTORY = before;
    h.cleanup();
  }
}

test("#937 a session's typed gh and git calls land redacted in the inventory, tagged with the ticket", async () => {
  const lines = await runWith({ flag: "1", commands: [`GH_TOKEN=${SECRET} gh issue view 1`, "npm test", "git fetch origin"] });
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => l.origin), ["agent", "agent"]);
  assert.ok(lines.every((l) => l.ticket === 1));
  assert.ok(!JSON.stringify(lines).includes(SECRET));
});

test("#937 without AFK_CALL_INVENTORY=1 a run leaves no inventory file", async () => {
  assert.equal(await runWith({ flag: undefined, commands: ["gh issue view 1"] }), null);
});
