import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadHandoff, renderHandoff } from "../../src/vitoproxy/vitoproxy-handoff.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";

const grants = parseGrants([{ name: "T", value: "sekret", hosts: ["h.test"], header: "x-t" }]);
const text = renderHandoff(grants);

test("stdin handoff round-trips the grants", () => {
  assert.deepEqual(loadHandoff({ channel: "stdin", stdinText: text }), grants);
});

test("a tmpfs file with mode 0600 loads and is deleted", () => {
  const path = join(mkdtempSync(join(tmpdir(), "vitoho-")), "handoff.json");
  writeFileSync(path, text);
  chmodSync(path, 0o600);
  assert.deepEqual(loadHandoff({ channel: "tmpfs-0600", path }), grants);
  assert.equal(existsSync(path), false);
});

test("a tmpfs file with a looser mode is refused, keeps its content out of the message, and is removed", () => {
  const path = join(mkdtempSync(join(tmpdir(), "vitoho-")), "handoff.json");
  writeFileSync(path, text);
  chmodSync(path, 0o644);
  assert.throws(() => loadHandoff({ channel: "tmpfs-0600", path }), (e) => /not 600/.test(e.message) && !e.message.includes("sekret"));
  assert.equal(existsSync(path), false);
});

test("env and argv channels are refused, as is anything unknown", () => {
  for (const channel of ["env", "argv", "socket"]) assert.throws(() => loadHandoff({ channel, stdinText: text }), /refused|unknown/);
});

test("invalid JSON refuses without echoing the input", () => {
  assert.throws(() => loadHandoff({ channel: "stdin", stdinText: "sekret{" }), (e) => !e.message.includes("sekret"));
});
