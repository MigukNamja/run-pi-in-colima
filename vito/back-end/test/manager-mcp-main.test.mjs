import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

test("the forwarder entry point answers initialize over stdio", async () => {
  const script = fileURLToPath(new URL("../src/manager-mcp.mjs", import.meta.url));
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, VITO_STEWARD_URL: "http://127.0.0.1:1", VITO_MANAGER_ID: "m", VITO_MANAGER_TOKEN: "t" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
  await new Promise((resolve) => child.on("close", resolve));
  assert.equal(JSON.parse(out.trim()).result.serverInfo.name, "vito-manager");
});
