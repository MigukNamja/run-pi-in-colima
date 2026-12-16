import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { readAllFiles } from "../../../../../harness/lib/readall.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..", "..");

const TPL_BASH = ["bin/lib/slice/tpl/afk.sh.tpl", "bin/lib/slice/tpl/tui.sh.tpl", "bin/lib/slice/tpl/entrypoint.sh.tpl"];
const ls = spawnSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" });
assert.equal(ls.status, 0, `git ls-files must run (the guard discovers host-run bash via the index): ${ls.stderr}`);
const hostBashFiles = ls.stdout
  .split("\n")
  .filter(Boolean)
  .filter((f) => (f.endsWith(".sh") || TPL_BASH.includes(f)) && !f.startsWith(".github/"));

const BASH4_ONLY = [
  [/\b(?:declare|local)\s+-[gnA]\b/, "declare/local -g/-n/-A (bash 4.2+ global scope, 4.3+ namerefs/associative)"],
  [/\bmapfile\b|\breadarray\b/, "mapfile/readarray (bash 4.0+)"],
  [/\bcoproc\b/, "coproc keyword (bash 4.0+)"],
  [/\|&/, "|& coprocess redirect (bash 4.0+)"],
  [/&>/, "&> / &>> redirect (bash 4.0+)"],
  [/;\;&/, ";;& fallthrough (bash 4.0+)"],
  [/\bwait\s+-n\b/, "wait -n (bash 4.3+)"],
  [/\bglobstar\b/, "shopt -s globstar (bash 4.0+)"],
  [/\[\[\s+-v\b/, "[[ -v var ]] (bash 4.2+)"],
  [/\bread\s+-d\b/, "read -d (bash 4.0+)"],
  [/\$\{[A-Za-z_][A-Za-z0-9_]*@/, "${var@Q}-style parameter transform (bash 4.4+)"],
  [/\$\{[^}]*,,|\$\{[^}]*\^\^/, "${var,,}/${var^^} case modification (bash 4.0+)"],
  [/\$\{[A-Za-z_][A-Za-z0-9_]*\[-/, "negative array index ${arr[-1]} (bash 4.3+)"],
  [/(?<!\$)\{[A-Za-z_][A-Za-z0-9_]*\}[<>]/, "{var}> / {var}>&- automatic fd allocation (bash 4.1+)"],
];

test("host-side bash stays macOS /bin/bash 3.2 compatible — no bash-4-only constructs anywhere", () => {
  const violations = [];
  const sources = readAllFiles(ROOT, hostBashFiles);
  for (const rel of hostBashFiles) {
    const src = sources.get(rel).toString("utf8");
    src.split("\n").forEach((line, i) => {
      for (const [re, label] of BASH4_ONLY) {
        if (re.test(line)) violations.push(`${rel}:${i + 1}: ${label}`);
      }
    });
  }
  assert.deepEqual(
    violations,
    [],
    `bash-4-only constructs found — macOS /bin/bash is 3.2 forever (GPLv3) and the user's Mac runs the installer with it ('declare: -g: invalid option' killed the smoke):\n${violations.join("\n")}`,
  );
});
