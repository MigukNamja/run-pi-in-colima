import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ceilings } from "../bin/lib/ccnscanlib/test/ccnscan-helpers.mjs";

/**
 * Seam: the CCN ceiling lives in one place, bin/lib/ccnscanlib/walk.py
 * (`CCN_CEILING`, read back through `ccnscan.py --ceilings`). Everything else
 * derives from it or is pinned to it here: the prose that states the number,
 * and the repowise health policy, which carries no number at all — repowise
 * hardcodes its own complex_method bar at CCN 9, so the repo disables that
 * biomarker, and brain_method with it, through a tracked rules file and leaves ccnscan the only judge of
 * a function's path count.
 */
const ROOT = resolve(import.meta.dirname, "..");
const RULES = ".repowise/health-rules.json";
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const git = (args, cwd = ROOT) => spawnSync("git", args, { cwd, encoding: "utf8" });

test("every prose statement of the CCN ceiling names the constant's value", () => {
  const { ccn } = ceilings();
  for (const file of ["docs/architecture/gates.md", ".github/workflows/test.yml", ".github/scripts/verifylocallib/usage.txt"]) {
    const text = file.endsWith("gates.md") ? read(file).split("\n").find((l) => l.startsWith("| `ccn` |")) : read(file);
    const found = [...text.matchAll(/CCN (\d+)/g)].map((m) => Number(m[1]));
    assert.ok(found.length > 0, `${file} no longer states the ceiling — the pin has nothing to hold`);
    for (const n of found) assert.equal(n, ccn, `${file} states CCN ${n} but the ceiling is ${ccn}`);
  }
});

test("the repowise health policy disables complex_method and brain_method and is tracked, so no checkout loses it", () => {
  assert.deepEqual(JSON.parse(read(RULES)), { disabled_biomarkers: ["complex_method", "brain_method"] });
  assert.equal(git(["ls-files", "--error-unmatch", RULES]).status, 0, `${RULES} must be tracked`);
  assert.equal(git(["check-ignore", "-q", RULES]).status, 1, `${RULES} must not be gitignored`);
  assert.equal(git(["check-ignore", "-q", ".repowise/config.yaml"]).status, 0, "the machine-local repowise config stays ignored");
});

const tangled = (n) => [
  "export function f(a, b, c, d) {",
  "  let t = 0;",
  "  for (const x of a) {",
  "    if (x > b && x < c) { t += x; } else if (x === d || x === 0) { t -= 1; }",
  "    while (t > 100) { t = t / 2; }",
  ...Array.from({ length: n - 7 }, (_, i) => `    if (x % ${i + 2}) { t = t + ${i}; }`),
  "  }",
  "  return t;",
  "}",
  "",
].join("\n");

function repowiseVerdict(withRules, ccn) {
  const dir = mkdtempSync(join(tmpdir(), "ccnceiling-"));
  try {
    const g = (...a) => assert.equal(git(a, dir).status, 0, `git ${a.join(" ")}`);
    g("init", "-q", "-b", "main");
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "t");
    writeFileSync(join(dir, "a.txt"), "x\n");
    if (withRules) {
      mkdirSync(join(dir, ".repowise"));
      writeFileSync(join(dir, RULES), read(RULES));
    }
    g("add", "-A");
    g("commit", "-q", "-m", "base");
    writeFileSync(join(dir, "a.mjs"), tangled(ccn));
    g("add", "-A");
    g("commit", "-q", "-m", "fn");
    const r = spawnSync("repowise", ["health", "check", "HEAD~1...HEAD", "--fail-on", "introduced", "--fail-at", "medium"], { cwd: dir, encoding: "utf8" });
    return r.error ? null : r.status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a function at the ceiling passes the repo's own policy through real repowise, and without the policy it would not", { skip: repowiseVerdict(true, 9) === null && "repowise is not installed" }, () => {
  const { ccn } = ceilings();
  assert.ok(ccn >= 9, "the probe shape is built from CCN 9 up");
  assert.equal(repowiseVerdict(true, ccn), 0, `a CCN ${ccn} function must clear the health floor under ${RULES}`);
  assert.equal(repowiseVerdict(false, 9), 1, "control: repowise's own CCN 9 bar refuses without the rules file");
});
