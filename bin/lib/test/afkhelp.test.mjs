import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const help = execFileSync("bash", [join(root, "bin/afk.sh"), "--help"], { encoding: "utf8" });
const lines = help.split("\n");
const vars = lines.map((l) => /^ {2}(AFK\w+)\s+\S/.exec(l)?.[1]).filter(Boolean);

const sources = () =>
  execFileSync("git", ["ls-files", "*.sh", "*.mjs", "*.mts", "*.awk", "*.tpl"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !/(^|\/)test\/|\.test\.mjs$|^harness\/|^docs\//.test(f));

const code = (f) =>
  readFileSync(join(root, f), "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

test("every --help line fits in 80 columns", () => {
  assert.deepEqual(lines.filter((l) => l.length > 80), []);
});

test("the implementation-history paragraph is gone from --help", () => {
  assert.doesNotMatch(help, /Preflights docker|inherited \(main\.mts/);
});

test("--help lists the environment variables, one per line", () => {
  assert.ok(vars.length >= 10);
  assert.equal(new Set(vars).size, vars.length);
});

test("each listed variable is read somewhere in the code", () => {
  const text = sources().map(code).join("\n");
  for (const v of vars) assert.match(text, new RegExp(`\\b${v}\\b`), v);
});

test("the shipped template carries the same help header", () => {
  const head = (f) => readFileSync(join(root, f), "utf8").split("\n").filter((l) => l.startsWith("#") && !l.startsWith("#!"));
  assert.deepEqual(head("bin/lib/slice/tpl/afk.sh.tpl"), head("bin/afk.sh"));
});
