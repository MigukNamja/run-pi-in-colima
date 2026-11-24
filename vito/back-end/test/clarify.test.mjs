import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSteward, seedRecord, waitFor } from "./server-fixture.mjs";
import { createToolCaller } from "../src/manager-tools.mjs";
import { ManagerTurn } from "../src/manager-turn.mjs";
import { createMockAgent } from "../src/manager-mock-agent.mjs";
import { readItems } from "../src/promptbox-store.mjs";
import "../src/clarify.mjs";

async function rig() {
  const runs = mkdtempSync(join(tmpdir(), "clarify-"));
  const steward = makeSteward({ runsDir: runs, mode: "hang" });
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running");
  const callTool = createToolCaller({ baseUrl: `http://127.0.0.1:${port}`, managerId: "m1", managerToken: steward.managerToken });
  const turn = new ManagerTurn({ agent: createMockAgent(), callTool, notify: async () => {} });
  return { runs, steward, callTool, turn };
}

test("a vague dry-run message posts one batch of default-first questions, accepting spawns with them, a clear one skips", async () => {
  const { runs, steward, turn, callTool } = await rig();
  const spawned = () => readdirSync(runs).filter((d) => d !== "m1" && existsSync(join(runs, d, "argv.json")));
  try {
    await turn.submit("fix it");
    const cards = readItems(runs, "m1").filter((i) => i.kind === "question");
    assert.equal(cards.length, 2);
    assert.ok(cards.every((c) => c.body.default && c.body.batchId === cards[0].body.batchId));
    assert.equal(spawned().length, 0);
    await assert.rejects(callTool("clarify", { questions: [{ question: "again?", default: "no" }] }), /409/);
    await turn.submit("yes");
    await waitFor(() => spawned().length === 1, "spawned run");
    const argv = readFileSync(join(runs, spawned()[0], "argv.json"), "utf8");
    assert.ok(argv.includes(cards[0].body.default) && argv.includes(cards[1].body.default));
    assert.equal(readItems(runs, "m1").filter((i) => i.kind === "question").length, 2);
    await turn.submit("add a retry to the upload client with tests please");
    await waitFor(() => spawned().length === 2, "second run");
    assert.equal(readItems(runs, "m1").filter((i) => i.kind === "question").length, 2);
  } finally {
    await steward.close();
  }
});

test("a clarify call with no questions or too many is refused with 400", async () => {
  const { steward, callTool } = await rig();
  try {
    await assert.rejects(callTool("clarify", { questions: [] }), /400/);
    const many = Array.from({ length: 6 }, (_, i) => ({ question: `q${i}`, default: "d" }));
    await assert.rejects(callTool("clarify", { questions: many }), /400/);
    await assert.rejects(callTool("clarify", { questions: [{ question: "q", default: "" }] }), /400/);
  } finally {
    await steward.close();
  }
});
