import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, waitForHandoff } from "../../src/vitoproxy/vitoproxy-main.mjs";
import { renderHandoff } from "../../src/vitoproxy/vitoproxy-handoff.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";
import { VitoProxyError } from "../../src/vitoproxy/vitoproxy-shared.mjs";

const base = () => mkdtempSync(join(tmpdir(), "vitomain-"));
const servers = [];
after(() => servers.forEach((s) => s.close()));

test("the server refuses to serve when the handoff file is absent", async () => {
  const dir = base();
  await assert.rejects(startServer({ handoffPath: join(dir, "none.json"), logDir: dir, port: 0, host: "127.0.0.1" }), VitoProxyError);
});

test("the server refuses to serve when the handoff is malformed, and a bad mode is refused too", async () => {
  const dir = base();
  const path = join(dir, "h.json");
  writeFileSync(path, "{nope", { mode: 0o600 });
  await assert.rejects(startServer({ handoffPath: path, logDir: dir, port: 0, host: "127.0.0.1" }), /not valid JSON/);
  writeFileSync(path, renderHandoff([]), { mode: 0o644 });
  await assert.rejects(startServer({ handoffPath: path, logDir: dir, port: 0, host: "127.0.0.1" }), /not 600/);
});

test("a valid handoff is loaded then deleted, and the server listens", async () => {
  const dir = base();
  const path = join(dir, "h.json");
  writeFileSync(path, renderHandoff(parseGrants([{ name: "T", value: "v", hosts: ["h.test"], header: "x-k" }])), { mode: 0o600 });
  const server = await startServer({ handoffPath: path, caDir: dir, logDir: join(dir, "log"), port: 0, host: "127.0.0.1" });
  servers.push(server);
  assert.equal(existsSync(path), false);
  assert.ok(server.address().port > 0);
});

test("waitForHandoff returns once the file lands and gives up after the timeout", async () => {
  const dir = base();
  const path = join(dir, "late.json");
  await waitForHandoff(path, { timeoutMs: 2000, stepMs: 10, sleep: async () => writeFileSync(path, "{}") });
  assert.ok(existsSync(path), "the handoff that landed on the first poll is the one waitForHandoff returns on");
  let polls = 0;
  await waitForHandoff(join(dir, "never"), { timeoutMs: 80, stepMs: 10, now: () => polls * 10, sleep: async () => { polls += 1; } });
  assert.equal(polls, 8, "a wait with no handoff polls the whole budget and no more");
});

test("the image runs the server as its command, carries openssl and copies only src", () => {
  const df = readFileSync(new URL("../../image/Dockerfile", import.meta.url), "utf8");
  assert.match(df, /apk add --no-cache openssl/);
  assert.match(df, /CMD \["node", "src\/vitoproxy\/vitoproxy-main\.mjs"\]/);
  assert.deepEqual(df.match(/^COPY .*/gm), ["COPY src/ ./src/"]);
});
