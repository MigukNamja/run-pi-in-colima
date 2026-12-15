import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { judgeBudget, loadBudget } from "../agentsbudgetgate.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const GATE = join(ROOT, ".github/scripts/agentsbudgetgate.mjs");
const BUDGET = ".github/scripts/agents-budget.json";

const git = (cwd, words) => spawnSync("git", words, { cwd, encoding: "utf8" });

function repo({ baseCap, cap, size }) {
  const dir = mkdtempSync(join(tmpdir(), "agentsbudget-"));
  mkdirSync(join(dir, ".github/scripts"), { recursive: true });
  const write = (c) => writeFileSync(join(dir, BUDGET), JSON.stringify({ cap: c, file: "AGENTS.md" }));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  write(baseCap);
  writeFileSync(join(dir, "AGENTS.md"), "x".repeat(10));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  write(cap);
  writeFileSync(join(dir, "AGENTS.md"), "é".repeat(size));
  return dir;
}

const gate = (dir) =>
  spawnSync("node", [GATE], { encoding: "utf8", env: { ...process.env, AGENTSBUDGET_ROOT: dir, VERIFY_BASE: "main" } });

test("a file within the cap and an unmoved cap pass, counting code points not bytes", () => {
  const r = gate(repo({ baseCap: 100, cap: 100, size: 100 }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /100\/100 chars/);
});

test("a file over the cap is refused with the overage", () => {
  const r = gate(repo({ baseCap: 100, cap: 100, size: 101 }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /1 over/);
});

test("raising the cap to fit the file is refused even though the file then fits", () => {
  const r = gate(repo({ baseCap: 100, cap: 150, size: 120 }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /100 -> 150/);
});

test("lowering the cap passes, and an unresolvable base is a refusal not a skip", () => {
  assert.equal(gate(repo({ baseCap: 100, cap: 90, size: 80 })).status, 0);
  const dir = repo({ baseCap: 100, cap: 100, size: 10 });
  const r = spawnSync("node", [GATE], { encoding: "utf8", env: { ...process.env, AGENTSBUDGET_ROOT: dir, VERIFY_BASE: "nope" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /undecided/);
});

test("judge reports nothing for a clean budget and the live tree's cap file is well-formed", () => {
  assert.deepEqual(judgeBudget({ budget: { cap: 5, file: "A" }, measured: 5, baseCap: null }), []);
  const live = JSON.parse(readFileSync(join(ROOT, BUDGET), "utf8"));
  assert.ok(Number.isInteger(live.cap) && live.cap > 0);
});

test("a malformed budget file is refused as undecided", () => {
  assert.throws(() => loadBudget('{"cap":"big","file":"AGENTS.md"}'), /needs an integer cap and a file/);
  assert.throws(() => loadBudget('{"cap":0,"file":"AGENTS.md"}'), /needs an integer cap and a file/);
  assert.deepEqual(loadBudget('{"cap":5,"file":"A"}'), { cap: 5, file: "A" });
});
