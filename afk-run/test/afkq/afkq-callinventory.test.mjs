import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, fakeGh, runQ } from "../afkqueue/afkqueue-helpers.mjs";
import { inventoryRecord, newInventoryRecorder, redact } from "../../src/afkq/afkq-callinventory.mjs";

const NOW = () => new Date("2026-11-21T00:00:00.000Z");
const bash = (command, toolName = "bash") => ({ type: "raw", line: JSON.stringify({ type: "tool_execution_start", toolName, args: { command } }) });
const FAKE = "A".repeat(36);
const HEADER = ["Author", "ization"].join("");

test("a typed gh, git or curl call is recorded in full, tagged agent", () => {
  const long = `gh issue view 12 --repo o/r --json title && git fetch origin ${"x".repeat(3000)}`;
  const rec = inventoryRecord(bash(long), NOW);
  assert.equal(rec.origin, "agent");
  assert.equal(rec.command, long);
  assert.equal(rec.at, "2026-11-21T00:00:00.000Z");
});

test("the capitalised tool name and chained commands match too", () => {
  assert.ok(inventoryRecord(bash("cd x && git push origin main", "Bash"), NOW));
  assert.ok(inventoryRecord(bash("echo hi | curl -s https://api.github.com/x"), NOW));
});

test("#957 a quoted or bash -c wrapped call is recorded and redacted", () => {
  assert.ok(inventoryRecord(bash('for c in "gh issue view 937"; do $c; done'), NOW));
  assert.ok(inventoryRecord(bash("bash -c 'git status'"), NOW));
  const rec = inventoryRecord(bash(`bash -c 'GH_TOKEN=plainvalue123 gh issue list'`), NOW);
  assert.ok(rec.command.includes("<redacted>"));
  assert.ok(!rec.command.includes("plainvalue123"));
});

test("calls that are not GitHub-shaped, and non-bash events, are not recorded", () => {
  assert.equal(inventoryRecord(bash("npm test"), NOW), null);
  assert.equal(inventoryRecord(bash("echo digit"), NOW), null);
  assert.equal(inventoryRecord({ type: "raw", line: "not json" }, NOW), null);
  assert.equal(inventoryRecord({ type: "toolCall", name: "bash", formattedArgs: "gh x" }, NOW), null);
  assert.equal(inventoryRecord({ type: "raw", line: JSON.stringify({ type: "tool_execution_start", toolName: "read", args: { command: "git x" } }) }, NOW), null);
});

test("every known secret shape is redacted before it reaches the log", () => {
  const shapes = [
    `gh api x -H "${HEADER}: Bearer ghp_${FAKE}"`,
    `curl -H '${HEADER}: token abc123def456' https://api.github.com`,
    `curl -H "${HEADER.toLowerCase()}: basic eC1hY2Nlc3M6c2VjcmV0" https://github.com`,
    `git clone https://x-access-token:s3cretvalue@github.com/o/r.git`,
    `GH_TOKEN=plainvalue123 gh issue list`,
    `GH_ENTERPRISE_TOKEN=plainvalue123 gh issue list`,
    `git remote add o https://github_pat_${"B".repeat(30)}@github.com/o/r`,
    `echo gho_${FAKE} ghs_${FAKE} ghu_${FAKE} ghr_${FAKE}`,
  ];
  for (const shape of shapes) {
    const out = redact(shape);
    for (const secret of [FAKE, "abc123def456", "eC1hY2Nlc3M6c2VjcmV0", "s3cretvalue", "plainvalue123", "B".repeat(30)]) assert.ok(!out.includes(secret), `${shape} -> ${out}`);
    assert.ok(out.includes("<redacted"), out);
  }
});

test("ordinary commands pass redaction unchanged", () => {
  const plain = "gh issue view 12 --repo MigukNamja/run-pi-in-colima --json title";
  assert.equal(redact(plain), plain);
});

test("the recorder writes nothing unless AFK_CALL_INVENTORY=1", () => {
  const root = mkdtempSync(join(tmpdir(), "inv-"));
  try {
    newInventoryRecorder({ env: {}, root, now: NOW })(bash("gh issue list"));
    assert.equal(existsSync(join(root, ".sandcastle", "logs", "call-inventory.jsonl")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("enabled, the recorder appends one redacted jsonl line per call with the ticket", () => {
  const root = mkdtempSync(join(tmpdir(), "inv-"));
  try {
    const record = newInventoryRecorder({ env: { AFK_CALL_INVENTORY: "1" }, root, ticket: 937, now: NOW });
    record(bash(`GH_TOKEN=plainvalue123 gh issue view 1`));
    record(bash("npm test"));
    record(bash("git fetch origin"));
    const lines = readFileSync(join(root, ".sandcastle", "logs", "call-inventory.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].ticket, 937);
    assert.ok(!lines[0].command.includes("plainvalue123"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unwritable log never throws into the run", () => {
  const root = mkdtempSync(join(tmpdir(), "inv-"));
  try {
    writeFileSync(join(root, ".sandcastle"), "a file where the directory should be");
    const record = newInventoryRecorder({ env: { AFK_CALL_INVENTORY: "1" }, root, now: NOW });
    assert.doesNotThrow(() => record(bash("gh issue list")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const rawLine = (obj) => ({ type: "raw", line: JSON.stringify(obj), iteration: 1, timestamp: new Date() });
const startEvent = (command) => rawLine({ type: "tool_execution_start", toolCallId: "c", toolName: "bash", args: { command } });
const WIRED_SECRET = `ghp_${"Z".repeat(36)}`;

async function runWith({ flag, commands }) {
  const h = fixture();
  if (flag === undefined) delete process.env.AFK_CALL_INVENTORY;
  else process.env.AFK_CALL_INVENTORY = flag;
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    const run = async ({ logging }) => {
      for (const command of commands) logging.onAgentStreamEvent(startEvent(command));
      h.commitStaging("#1: the work");
      return { iterations: [{ sessionId: "s1" }] };
    };
    await runQ(h, { gh, run, unreviewed: true, sessionRetries: 0 });
    const file = join(h.dir, ".sandcastle", "logs", "call-inventory.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : null;
  } finally {
    const before = process.env.AFK_CALL_INVENTORY;
    if (before === undefined) delete process.env.AFK_CALL_INVENTORY;
    else process.env.AFK_CALL_INVENTORY = before;
    h.cleanup();
  }
}

test("#937 a session's typed gh and git calls land redacted in the inventory, tagged with the ticket", async () => {
  const lines = await runWith({ flag: "1", commands: [`GH_TOKEN=${WIRED_SECRET} gh issue view 1`, "npm test", "git fetch origin"] });
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => l.origin), ["agent", "agent"]);
  assert.ok(lines.every((l) => l.ticket === 1));
  assert.ok(!JSON.stringify(lines).includes(WIRED_SECRET));
});

test("#937 without AFK_CALL_INVENTORY=1 a run leaves no inventory file", async () => {
  assert.equal(await runWith({ flag: undefined, commands: ["gh issue view 1"] }), null);
});
