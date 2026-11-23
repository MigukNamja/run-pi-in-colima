import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { makeSteward, seedRecord, waitFor } from "./server-fixture.mjs";
import { createToolCaller, MANAGER_TOOLS, toolDescriptors } from "../src/manager-tools.mjs";
import { createForwarder, serveStdio } from "../src/manager-mcp.mjs";
import { ManagerTurn } from "../src/manager-turn.mjs";
import { createMockAgent, dryRunRequested } from "../src/manager-mock-agent.mjs";
import { readItems } from "../src/promptbox-store.mjs";

async function rig(options = {}, agent = createMockAgent()) {
  const runs = mkdtempSync(join(tmpdir(), "manager-turn-"));
  const steward = makeSteward({ runsDir: runs, mode: "hang" });
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running");
  const callTool = createToolCaller({ baseUrl: `http://127.0.0.1:${port}`, managerId: "m1", managerToken: steward.managerToken });
  const notices = [];
  const turn = new ManagerTurn({ agent, callTool, notify: async (text) => notices.push(text), ...options });
  return { runs, steward, callTool, notices, turn };
}

test("a dry-run chat starts a run through spawn", async () => {
  const { runs, steward, turn } = await rig();
  try {
    assert.deepEqual(await turn.submit("build the thing"), { status: "done" });
    await waitFor(() => readdirSync(runs).some((d) => d !== "m1" && existsSync(join(runs, d, "argv.json"))), "spawned run");
  } finally {
    await steward.close();
  }
});

test("a stuck mock turn is killed at the limit and a notice is posted", async () => {
  const { steward, turn, notices } = await rig({ timeoutMs: 20 }, createMockAgent({ script: [{ hang: true }] }));
  try {
    assert.deepEqual(await turn.submit("hang"), { status: "killed" });
    assert.match(notices[0], /killed/);
    assert.equal(turn.busy, false);
  } finally {
    await steward.close();
  }
});

test("turns run one at a time and a failing turn posts a notice", async () => {
  const order = [];
  const agent = {
    async run({ message }) {
      order.push(`start ${message}`);
      await new Promise((r) => setTimeout(r, 10));
      order.push(`end ${message}`);
      if (message === "b") throw new Error("nope");
    },
  };
  const notices = [];
  const turn = new ManagerTurn({ agent, callTool: null, notify: async (t) => notices.push(t) });
  const results = await Promise.all([turn.submit("a"), turn.submit("b")]);
  assert.deepEqual(order, ["start a", "end a", "start b", "end b"]);
  assert.equal(results[1].status, "failed");
  assert.match(notices[0], /nope/);
});

test("the forwarder lists tools, forwards spawn and reaches no decision", async () => {
  const { runs, steward, callTool } = await rig();
  try {
    const handle = createForwarder(callTool);
    const list = await handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = list.result.tools.map((t) => t.name);
    assert.ok(names.includes("spawn"));
    assert.ok(!JSON.stringify([toolDescriptors(), MANAGER_TOOLS]).includes("decision"));
    const spawned = await handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "spawn", arguments: { task: "x" } } });
    const id = JSON.parse(spawned.result.content[0].text).id;
    await waitFor(() => existsSync(join(runs, id, "argv.json")), "child start");
    const denied = await handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "decision", arguments: { action: "land-run" } } });
    assert.equal(denied.result.isError, true);
    const action = await handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "action", arguments: { body: "hi" } } });
    assert.equal(action.result.isError, undefined);
    assert.equal(readItems(runs, "m1").length, 1);
    assert.equal((await handle({ jsonrpc: "2.0", id: 5, method: "bogus" })).error.code, -32601);
    assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
    assert.equal((await handle({ jsonrpc: "2.0", id: 6, method: "initialize" })).result.serverInfo.name, "vito-manager");
  } finally {
    await steward.close();
  }
});

test("serveStdio answers one JSON line per request", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const rl = serveStdio(createForwarder(async () => ({})), input, output);
  input.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\nnot json\n');
  const lines = [];
  output.on("data", (d) => lines.push(...String(d).split("\n").filter(Boolean)));
  await waitFor(() => lines.length === 2, "two replies");
  assert.ok(lines.map((l) => JSON.parse(l)).some((m) => m.error?.code === -32700));
  rl.close();
});

test("dry run is chosen by option or env flag", () => {
  assert.equal(dryRunRequested({ dryRun: true }, {}), true);
  assert.equal(dryRunRequested({}, { VITO_MANAGER_DRY_RUN: "1" }), true);
  assert.equal(dryRunRequested({}, {}), false);
});
