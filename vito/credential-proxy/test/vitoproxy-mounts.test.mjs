import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startProxy } from "../src/vitoproxy-lifecycle.mjs";
import { parseGrants } from "../src/vitoproxy-policy.mjs";

const FORBIDDEN = [".cezar", "cezar-fork", ".sandcastle-secrets", "/Users", "Library/Keychains"];

test("the proxy's own bind mounts name neither the Cezar store, the cezar-fork checkout nor the AFK store", () => {
  const calls = [];
  startProxy({
    docker: (args) => { calls.push(args); return ""; },
    runId: "r1", image: "img", command: ["x"], caDir: "/tmp/r/ca", logDir: "/tmp/r/log",
    grants: parseGrants([{ name: "T", value: "v", hosts: ["h"], header: "a" }]),
  });
  const mounts = calls.flatMap((a) => a.flatMap((v, i) => (a[i - 1] === "-v" ? [v] : [])));
  assert.equal(mounts.length, 2);
  for (const m of mounts) for (const f of FORBIDDEN) assert.ok(!m.includes(f), `${m} names ${f}`);
});

test("the recorded sandbox mount table shows no Cezar store, (the cezar-fork checkout rides in the workspace mount, a follow-up for the Vito sandbox flavor)", () => {
  const table = readFileSync(new URL("./fixtures/sandbox-mounts.txt", import.meta.url), "utf8").split("\n").filter(Boolean);
  const targets = table.map((l) => l.split(" ")[0]);
  assert.ok(targets.includes("/home/agent/workspace"));
  for (const t of targets) for (const f of [".cezar", ".colima", "Library/Keychains", ".sandcastle-secrets"]) assert.ok(!t.includes(f), `${t} exposes ${f}`);
  assert.ok(targets.every((t) => !t.startsWith("/Users/") || t.endsWith("/.git")));
});
