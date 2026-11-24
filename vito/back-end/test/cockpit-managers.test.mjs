import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSteward, request, seedRecord, sseCollect } from "./server-fixture.mjs";
import { createSteward } from "../src/server.mjs";
import { REAL_FIXTURES, stubSupervisor } from "./cockpit-fixture.mjs";
import { appendItem, readMemoryEntries } from "../src/promptbox-store.mjs";
import { serveWorkspaceEvents } from "../src/cockpit-workspace-events.mjs";
import { EventEmitter } from "node:events";

const JSON_HEADERS = { "content-type": "application/json" };
const V1 = "/api/v1/workspace";
const send = (port, method, path, body) => request(port, method, path, { headers: JSON_HEADERS, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (promise) => JSON.parse((await promise).text);

async function rig(options = {}) {
  const runs = mkdtempSync(join(tmpdir(), "cockpit-managers-"));
  seedRecord(runs, "m1", "running", { task: "Watch the repo\nmore" });
  const steward = "managersEnabled" in options
    ? createSteward({ port: 0, runsDir: runs, repoRoot: runs, fixturesDir: REAL_FIXTURES, supervisor: stubSupervisor(), ...options })
    : makeSteward({ runsDir: runs, managerTurn: { submit: async () => {} } });
  const { port } = await steward.listen();
  return { runs, steward, port };
}

test("a manager is listed, chats, and its message is a user row", async () => {
  const { runs, steward, port } = await rig();
  try {
    assert.deepEqual((await json(request(port, "GET", `${V1}/managers`))).managers, []);
    const sent = await send(port, "POST", `${V1}/managers/m1/messages`, { text: " hello " });
    assert.equal(sent.status, 200);
    assert.equal(JSON.parse(sent.text).message.text, "hello");
    const list = (await json(request(port, "GET", `${V1}/managers`))).managers;
    assert.equal(list[0].name, "Watch the repo");
    assert.equal(list[0].preview, "hello");
    const page = await json(request(port, "GET", `${V1}/managers/m1/messages?limit=1`));
    assert.deepEqual(page.messages.map((m) => m.kind), ["user"]);
    assert.equal(page.hasMore, false);
    assert.equal((await send(port, "POST", `${V1}/managers/m1/messages`, { text: " " })).status, 400);
    assert.equal((await send(port, "POST", `${V1}/managers/nope/messages`, { text: "x" })).status, 404);
    assert.ok(runs);
  } finally {
    await steward.close();
  }
});

test("an action card is decided once and leaves the pending list", async () => {
  const { runs, steward, port } = await rig();
  try {
    const action = { type: "add-job", name: "n", prompt: "p", everyMinutes: 15 };
    const { item } = appendItem(runs, "m1", { kind: "action", body: { action, reason: "why" } });
    const pending = await json(request(port, "GET", `${V1}/managers/m1/messages?pending=1`));
    assert.equal(pending.messages[0].status, "pending");
    assert.equal((await json(request(port, "GET", `${V1}/attention`))).counts.approval, 1);
    const path = `${V1}/managers/m1/actions/${item.id}/decision`;
    assert.equal((await send(port, "POST", path, { decision: "maybe" })).status, 400);
    assert.equal((await send(port, "POST", path, { decision: "reject" })).status, 200);
    assert.equal((await send(port, "POST", path, { decision: "approve" })).status, 409);
    assert.equal((await send(port, "POST", `${V1}/managers/m1/actions/zzz/decision`, { decision: "approve" })).status, 404);
    assert.deepEqual((await json(request(port, "GET", `${V1}/managers/m1/messages?pending=1`))).messages, []);
  } finally {
    await steward.close();
  }
});

test("questions are answered or dismissed and attention follows", async () => {
  const { runs, steward, port } = await rig();
  try {
    appendItem(runs, "m1", { kind: "question", body: { question: "Ship it?", header: "Ship", options: ["yes", "no"] } });
    const second = appendItem(runs, "m1", { kind: "question", body: "Another?" }).item;
    const view = await json(request(port, "GET", `${V1}/questions`));
    assert.equal(view.counts.live, 2);
    const attention = await json(request(port, "GET", `${V1}/attention`));
    assert.deepEqual(attention.items[0].options, ["yes", "no"]);
    assert.equal(attention.counts.total, 2);
    const key = encodeURIComponent(view.open[0].key);
    const answered = await json(send(port, "POST", `${V1}/questions/${key}/answer`, { text: "yes" }));
    assert.equal(answered.item.closed.reason, "answered");
    const dismissed = await json(send(port, "POST", `${V1}/questions/${encodeURIComponent(`m:m1:${second.id}`)}/dismiss`));
    assert.equal(dismissed.item.closed.reason, "dismissed");
    const after = await json(request(port, "GET", `${V1}/questions`));
    assert.equal(after.counts.live, 0);
    assert.equal(after.closed.length, 2);
    assert.equal((await send(port, "POST", `${V1}/questions/m%3Am1%3Anope/dismiss`)).status, 404);
    assert.equal((await send(port, "POST", `${V1}/questions/${key}/answer`, {})).status, 400);
    const chat = await json(request(port, "GET", `${V1}/managers/m1/messages?kind=user`));
    assert.equal(chat.messages[0].text, "yes");
  } finally {
    await steward.close();
  }
});

test("memory entries are written, listed and deleted within the budget", async () => {
  const { steward, port } = await rig();
  try {
    const path = `${V1}/managers/m1/memory/likes-tests`;
    const put = await json(send(port, "PUT", path, { kind: "preference", text: "likes tests", source: "user" }));
    assert.equal(put.entries[0].key, "likes-tests");
    assert.equal(put.limits.entries, 40);
    assert.equal((await send(port, "PUT", path, { kind: "nope", text: "x", source: "user" })).status, 400);
    assert.equal((await send(port, "PUT", path, { kind: "pointer", text: "x".repeat(281), source: "user" })).status, 400);
    assert.equal((await json(request(port, "GET", `${V1}/managers/m1/memory`))).entries.length, 1);
    assert.deepEqual((await json(send(port, "DELETE", path))).entries, []);
  } finally {
    await steward.close();
  }
});

test("the workspace stream carries manager frames", async () => {
  const { steward, port } = await rig();
  try {
    const collected = sseCollect(port, `${V1}/events`, { until: (text) => text.includes("manager-change") && text.includes("manager-message") });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await send(port, "POST", `${V1}/managers/m1/messages`, { text: "ping" });
    const text = await collected;
    assert.match(text, /event: manager-message\ndata: .*"managerId":"m1"/);
    assert.match(text, /event: manager-change\ndata: .*"id":"m1"/);
  } finally {
    await steward.close();
  }
});

test("every manager route answers 409 when managers are disabled", async () => {
  const { steward, port } = await rig({ managersEnabled: false });
  try {
    for (const path of ["managers", "managers/m1/messages", "managers/m1/memory", "questions", "attention"]) {
      assert.equal((await request(port, "GET", `${V1}/${path}`)).status, 409, path);
    }
    assert.equal((await send(port, "POST", `${V1}/managers/m1/messages`, { text: "x" })).status, 409);
    assert.equal((await request(port, "GET", `${V1}/events`)).status, 409);
  } finally {
    await steward.close();
  }
});

test("memory over the byte budget is refused and rolled back; a corrupt entries file reads empty", async () => {
  const { runs, steward, port } = await rig();
  try {
    const text = "x".repeat(280);
    let last;
    for (let i = 0; i < 30 && (!last || last.status === 200); i += 1) {
      last = await send(port, "PUT", `${V1}/managers/m1/memory/k${i}`, { kind: "pointer", text, source: "user" });
    }
    assert.equal(last.status, 409);
    assert.match(last.text, /size budget/);
    const kept = (await json(request(port, "GET", `${V1}/managers/m1/memory`))).entries.length;
    assert.ok(kept > 0 && kept < 30);
    writeFileSync(join(runs, "m1", "promptbox", "memory-entries.json"), "{not json");
    assert.deepEqual(readMemoryEntries(runs, "m1"), []);
  } finally {
    await steward.close();
  }
});

test("the workspace stream writes keep-alive comments on its timer", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const writes = [];
  const res = Object.assign(new EventEmitter(), { writeHead() {}, write: (chunk) => writes.push(chunk), end() {} });
  const ctx = { workspaceBus: new EventEmitter(), streams: new Set() };
  serveWorkspaceEvents(res, ctx);
  t.mock.timers.tick(25_000);
  assert.ok(writes.includes(": keep-alive\n\n"));
  for (const cleanup of ctx.streams) cleanup();
});
