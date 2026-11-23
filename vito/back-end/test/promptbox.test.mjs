import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSteward, request, seedEvents, seedRecord } from "./server-fixture.mjs";

const JSON_HEADERS = { "content-type": "application/json" };
const post = (port, path, body, method = "POST") => request(port, method, path, { headers: JSON_HEADERS, body: JSON.stringify(body) });

test("prompt box records survive a restart, resend appends once, run files untouched", async () => {
  const runs = mkdtempSync(join(tmpdir(), "promptbox-"));
  seedRecord(runs, "r1", "done");
  seedEvents(runs, "r1", [1, 2]);
  const record = readFileSync(join(runs, "r1", "record.json"), "utf8");
  const events = readFileSync(join(runs, "r1", "events.ndjson"), "utf8");
  const base = "/api/vito/runs/r1/promptbox";

  let steward = makeSteward({ runsDir: runs });
  let { port } = await steward.listen();
  const first = await post(port, `${base}/messages`, { kind: "chat", body: "hi", idempotencyKey: "k1" });
  const again = await post(port, `${base}/messages`, { kind: "chat", body: "hi", idempotencyKey: "k1" });
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal(JSON.parse(again.text).id, JSON.parse(first.text).id);
  assert.equal((await post(port, `${base}/messages`, { kind: "question", body: { q: "ok?" } })).status, 201);
  assert.equal((await post(port, `${base}/messages`, { kind: "action", body: { do: "x" } })).status, 201);
  assert.equal((await post(port, `${base}/memory`, { memory: "remember" }, "PUT")).status, 200);
  await steward.close();

  steward = makeSteward({ runsDir: runs });
  ({ port } = await steward.listen());
  const all = JSON.parse((await request(port, "GET", base)).text);
  assert.deepEqual(all.items.map((i) => i.kind), ["chat", "question", "action"]);
  assert.equal(all.memory, "remember");
  assert.equal(JSON.parse((await request(port, "GET", `${base}/messages`)).text).items.length, 3);
  assert.equal(JSON.parse((await request(port, "GET", `${base}/memory`)).text).memory, "remember");
  await steward.close();

  assert.ok(existsSync(join(runs, "r1", "promptbox", "files")));
  assert.equal(readFileSync(join(runs, "r1", "record.json"), "utf8"), record);
  assert.equal(readFileSync(join(runs, "r1", "events.ndjson"), "utf8"), events);
});

test("prompt box refuses bad input, wrong methods and unknown runs", async () => {
  const runs = mkdtempSync(join(tmpdir(), "promptbox-"));
  seedRecord(runs, "r1", "done");
  const steward = makeSteward({ runsDir: runs });
  const { port } = await steward.listen();
  try {
    const base = "/api/vito/runs/r1/promptbox";
    assert.equal((await post(port, `${base}/messages`, { kind: "nope", body: "x" })).status, 400);
    assert.equal((await post(port, `${base}/messages`, { kind: "chat" })).status, 400);
    assert.equal((await post(port, `${base}/messages`, { kind: "chat", body: "x", idempotencyKey: "" })).status, 400);
    assert.equal((await post(port, `${base}/messages`, [])).status, 400);
    assert.equal((await request(port, "POST", `${base}/messages`, { headers: JSON_HEADERS, body: "{" })).status, 400);
    assert.equal((await post(port, `${base}/memory`, { memory: 3 }, "PUT")).status, 400);
    assert.equal((await post(port, `${base}/memory`, {})).status, 405);
    assert.equal((await post(port, `${base}/messages`, {}, "PUT")).status, 405);
    assert.equal((await post(port, base, {})).status, 405);
    assert.equal((await request(port, "GET", "/api/vito/runs/zz/promptbox")).status, 404);
  } finally {
    await steward.close();
  }
});

test("prompt box keeps appending after a torn trailing line", async () => {
  const runs = mkdtempSync(join(tmpdir(), "promptbox-"));
  seedRecord(runs, "r1", "done");
  const dir = join(runs, "r1", "promptbox");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "items.ndjson"), `${JSON.stringify({ id: "a", seq: 1, kind: "chat", body: "x" })}\n{"id":"b","se`);
  const steward = makeSteward({ runsDir: runs });
  const { port } = await steward.listen();
  try {
    const base = "/api/vito/runs/r1/promptbox/messages";
    assert.equal((await post(port, base, { kind: "chat", body: "y" })).status, 201);
    const items = JSON.parse((await request(port, "GET", base)).text).items;
    assert.deepEqual(items.map((i) => i.seq), [1, 2]);
  } finally {
    await steward.close();
  }
});
