import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { RULES, scanText } from "../../../harness/lib/orphanscan.mjs";
import { spawnJoined } from "../suite-spawn.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const EXEMPT = new Set([".github/scripts/test/noorphans.test.mjs", "guards/suitesupervisor.test.mjs", "guards/portability.test.mjs", "harness/lib/orphanscan.mjs"]);
const ALLOWED = new Set(readFileSync(resolve(ROOT, ".github/scripts/test/noorphans.allow.txt"), "utf8").split("\n").filter(Boolean));

const FIXTURES = {
  detached: 'spawn("sleep", ["1"], { detached: true });',
  unref: "child.unref();",
  nohup: "nohup sleep 5",
  newsession: "set" + "sid sleep 5",
  disown: "sleep 5 & disown",
  "background-&": "sleep 5 &",
  "unawaited-spawn": '  spawn("sleep", ["1"]);',
  "daemon-workload": 'spawnSync("docker", ["ps"]);',
};

test("every banned construct is found, one fixture each", () => {
  assert.deepEqual(Object.keys(FIXTURES).sort(), RULES.map((r) => r.id).sort());
  for (const [id, text] of Object.entries(FIXTURES)) {
    assert.ok(scanText(text).some((f) => f.rule === id), `${id} not flagged in: ${text}`);
  }
});

test("timer unref and the approved wrapper are not findings", () => {
  assert.deepEqual(scanText("watchdog.unref();"), []);
  assert.deepEqual(scanText('const child = spawn("sleep", ["1"]);\nawait spawnJoined("sleep", ["0"]);'), []);
});

const shellHits = (text) => scanText(text, "x.sh").filter((f) => f.rule === "background-&");

test("a shell & whose pid is waited for is not a finding", () => {
  assert.deepEqual(shellHits("run_it &\npid=$!\nwait \"$pid\"\n"), []);
  assert.deepEqual(shellHits("a &\nb &\nwait\n"), []);
  assert.deepEqual(shellHits("  local p\n  cmd >\"$o\" &\n  p=$!\n  ( wait \"$p\" ) || true\n"), []);
});

test("a shell & with no wait for it is still a finding", () => {
  assert.equal(shellHits("sleep 5 &\n").length, 1);
  assert.equal(shellHits("# wait for it\nsleep 5 &\n").length, 1);
  assert.equal(shellHits("sleep 5 &\npid=$!\nwait \"$other\"\n").length, 1);
  assert.equal(shellHits("w() {\n  ( sleep 1; kill \"$1\" ) &\n  printf '%s\\n' \"$!\"\n}\nk=\"$(w 5)\"\nwait \"$k\"\n").length, 1);
  assert.equal(shellHits("( sleep 1 && kill \"$g\" ) >/dev/null 2>&1 &\nk=$!\nwait \"$k\"\n").length, 1);
  assert.equal(shellHits("( refresh ) </dev/null >/dev/null 2>&1 &\n").length, 1);
  assert.equal(shellHits("( refresh ) </dev/null >/dev/null 2>&1 &\nwait\n").length, 1);
  assert.equal(scanText("sleep 5 &\nwait\n", "x.mjs").length, 1);
});

test("spawnJoined waits for close, returns the output and status", async () => {
  const r = await spawnJoined(process.execPath, ["-e", "console.log('hi'); process.exit(3)"]);
  assert.equal(r.code, 3);
  assert.equal(r.stdout.trim(), "hi");
});

test("no test, helper, bin or script leaves a process behind outside the allowlist", () => {
  const ls = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" });
  const files = ls.stdout.split("\0").filter((f) => /\.(mjs|cjs|js|sh|ts)$/.test(f) && !f.includes("node_modules") && !EXEMPT.has(f) && (/(^|\/)test\//.test(f) || /^(guards|harness|bin|scripts|\.github\/scripts)\//.test(f)));
  const bad = [];
  for (const f of files) {
    const hits = scanText(readFileSync(resolve(ROOT, f), "utf8"), f);
    if (hits.length && !ALLOWED.has(f)) bad.push(`${f}:${hits[0].line} ${hits[0].rule} — ${hits[0].remedy}`);
  }
  assert.deepEqual(bad, []);
  const stale = [...ALLOWED].filter((f) => !files.includes(f) || scanText(readFileSync(resolve(ROOT, f), "utf8"), f).length === 0);
  assert.deepEqual(stale, [], "remove allowlist entries that no longer have findings");
});
