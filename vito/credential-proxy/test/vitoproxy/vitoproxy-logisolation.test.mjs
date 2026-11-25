import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startProxy, sandboxEnv, sandboxNetwork, LOG_DIR, names } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";

function capture() {
  const calls = [];
  startProxy({
    docker: (args) => { calls.push(args); return ""; },
    runId: "r1", image: "img", command: ["x"], caDir: "/tmp/r/ca", logDir: "/tmp/r/log",
    grants: parseGrants([{ name: "T", value: "v", hosts: ["h"], header: "a" }]),
  });
  return calls;
}

test("the log directory is mounted into the proxy container alone, on an internal network", () => {
  const calls = capture();
  const mounted = calls.filter((a) => a.some((v) => v.includes(`:${LOG_DIR}`)));
  assert.equal(mounted.length, 1);
  assert.equal(mounted[0][0], "run");
  assert.ok(mounted[0].includes(names("r1").container));
  assert.ok(calls.some((a) => a[0] === "network" && a[1] === "create" && a.includes("--internal")));
});

test("nothing the sandbox is given names the log path, the host log directory or a mount", () => {
  const given = [...Object.values(sandboxEnv()), sandboxNetwork("r1")];
  for (const v of given) {
    assert.ok(!v.includes("/var/log/vitoproxy") && !v.includes("/tmp/r/log"), v);
  }
  const table = readFileSync(new URL("../fixtures/sandbox-mounts.txt", import.meta.url), "utf8");
  assert.ok(!table.includes("vitoproxy"));
});

test("the server source never serves files from the log directory", () => {
  for (const f of ["vitoproxy-server.mjs", "vitoproxy-forward.mjs"]) {
    const src = readFileSync(new URL(`../../src/vitoproxy/${f}`, import.meta.url), "utf8");
    assert.ok(!/readFile|createReadStream/.test(src), f);
  }
});
