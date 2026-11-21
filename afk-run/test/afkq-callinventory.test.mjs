import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventoryRecord, newInventoryRecorder, redact } from "../src/afkq/afkq-callinventory.mjs";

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
