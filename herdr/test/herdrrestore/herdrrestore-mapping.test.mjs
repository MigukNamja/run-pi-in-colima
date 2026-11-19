import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("§4.4 dual-path mapping: host ref for the metadata, in-container path for the argv", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.CONTAINER_SESSION_DIR, "/home/agent/workspace/.sandcastle/pi-sessions", "fixed by the scaffold's PI_CODING_AGENT_SESSION_DIR + bind mount");
    const m = mod.sessionPaths({ hostSessionsDir: "/Users/mac/proj/.sandcastle/pi-sessions", sessionId: "abc123.jsonl" });
    assert.ok(m.ok);
    assert.equal(m.hostPath, "/Users/mac/proj/.sandcastle/pi-sessions/abc123.jsonl", "agent_session_path stays HOST-side (staleness checks run on the host)");
    assert.equal(m.containerPath, "/home/agent/workspace/.sandcastle/pi-sessions/abc123.jsonl", "the argv's --session stays container-side");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.4 prefix assertion: the bind-mount twin check and its refusal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.sessionPrefixHolds("/x/.sandcastle/pi-sessions"), true);
    assert.equal(mod.sessionPrefixHolds("/home/agent/workspace/.sandcastle/pi-sessions"), true, "the in-container dir itself trivially holds");
    assert.equal(mod.sessionPrefixHolds("/tmp/somewhere-else", "/home/agent/workspace/.sandcastle/pi-sessions"), false);
    assert.equal(mod.sessionPrefixHolds("/Users/mac/proj/.sandcastle/pi-sessions-old"), false, "the twin must be a real path-tail match, not a prefix of characters");
    const refused = mod.sessionPaths({ hostSessionsDir: "/tmp/elsewhere", sessionId: "a.jsonl" });
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /prefix rewrite does not hold/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.4 unsafe session file names are refused (the basename lands in a host-typed command)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(BROKER_SRC);
    const host = "/Users/mac/proj/.sandcastle/pi-sessions";
    for (const id of ["a/b.jsonl", "../escape.jsonl", "notes.txt", ".hidden.jsonl", "", "a'.jsonl", "a\nb.jsonl"]) {
      const m = mod.sessionPaths({ hostSessionsDir: host, sessionId: id });
      assert.equal(m.ok, false, `session name ${JSON.stringify(id)} must be refused`);
      assert.match(m.reason, /unsafe session file name/);
    }
    assert.ok(mod.sessionPaths({ hostSessionsDir: host, sessionId: "9f01b2c3-us-4d5e-6f7a-8b9c0d1e2f3a.jsonl" }).ok, "pi's dashed ids pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
