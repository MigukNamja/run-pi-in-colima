import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TOKENS = [
  new RegExp(["unsh", "are"].join(""), "i"),
  new RegExp(["egress", "-deny"].join(""), "i"),
  new RegExp(["egress", "lib"].join(""), "i"),
  new RegExp(["RPI", "_TEST", "_EGRESS"].join(""), "i"),
  new RegExp(["RPI", "_EGRESS", "_DENIED", "_NS"].join(""), "i"),
  new RegExp(["CLONE", "_NEWNET"].join(""), "i"),
  new RegExp(["ip link", "set lo up"].join(" "), "i"),
  new RegExp(["ns", "enter"].join(""), "i"),
  new RegExp(/\bsetns\b/i),
  new RegExp(["slirp", "4netns"].join(""), "i"),
  new RegExp(["b", "wrap"].join(""), "i"),
];
const WRAP = /--network[ =]none/;
const WRAP_SURFACES = /^(scripts\/|\.github\/scripts\/|afk-run\/|\.sandcastle\/|harness\/|test\/)/;
const BENIGN = /unshared/gi;
const EXEMPT = new Set(["AGENTS.md", "guards/noegressdeny.test.mjs"]);

const tracked = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\0").filter(Boolean);

const reintroduces = (line) => TOKENS.some((t) => t.test(line.replace(BENIGN, "")));

test("no tracked path names the removed kernel egress-closure layer", () => {
  const hits = tracked.filter((f) => !EXEMPT.has(f) && (TOKENS.some((t) => t.test(f)) || WRAP.test(f)));
  assert.deepEqual(hits, [], "the layer was removed on purpose (AGENTS.md): do not bring it back");
});

test("no tracked file reintroduces the removed layer, its knobs or its isolated-network wrap", () => {
  const hits = [];
  for (const f of tracked) {
    if (EXEMPT.has(f)) continue;
    let text;
    try { text = readFileSync(join(ROOT, f), "utf8"); } catch { continue; }
    if (text.includes("\0")) continue;
    text.split("\n").forEach((l, i) => {
      if (reintroduces(l) || (WRAP_SURFACES.test(f) && WRAP.test(l))) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, [], "the layer was removed on purpose (AGENTS.md): do not bring it back — the in-process guard is the closure");
});

test("the guard is the closure: harness/lib/netguard.cjs stays the test phase's only network closure and honours no opt-out", () => {
  const guard = readFileSync(join(ROOT, "harness", "lib", "netguard.cjs"), "utf8");
  assert.ok(guard.includes("ERR_TEST_EGRESS_DENIED"), "the guard's error code is the pin the suites assert");
  assert.doesNotMatch(guard, new RegExp(["RPI", "_TEST", "_EGRESS"].join("")), "the guard honours no environment opt-out");
});
