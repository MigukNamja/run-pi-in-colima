import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpTree } from "../harness/lib/cptree.mjs";
import { CLASSES, ROOT, classSteps, rows, steps } from "../.github/scripts/test/steplist.mjs";

const MIRROR = join(ROOT, ".github", "scripts", "verify-local.sh");
const LIB = join(ROOT, ".github", "scripts", "verifylocallib");
const HOOK = join(ROOT, ".githooks", "pre-push");
const read = (file) => readFileSync(file, "utf8");

function mirror() {
  const dir = mkdtempSync(join(tmpdir(), "stepregistry-"));
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  cpTree(LIB, join(dir, ".github", "scripts", "verifylocallib"), { recursive: true });
  cpTree(MIRROR, join(dir, ".github", "scripts", "verify-local.sh"));
  return dir;
}

const list = (dir, words) =>
  spawnSync("bash", [".github/scripts/verify-local.sh", ...words], { cwd: dir, encoding: "utf8" });

test("the registry is the only place a step name is declared — no router keeps a literal list", () => {
  assert.doesNotMatch(read(MIRROR), /^STEPS=\([a-z]/m, "verify-local.sh must not declare a step list of its own");
  assert.doesNotMatch(read(HOOK), /^GATE_STEPS=\([a-z]/m, "the hook must not declare a step list of its own");
  assert.doesNotMatch(read(join(LIB, "hints.sh")), /\bstep_[a-z]/, "hints.sh must not arm a case per step");
  const routers = read(MIRROR) + read(join(LIB, "registry.sh")) + read(join(LIB, "hints.sh")) + read(join(LIB, "lanes.sh"));
  assert.doesNotMatch(routers, /\bSTEP_(FUNC|CLASS|HINT|SKIP_WHY)\[/, "no associative-array step table survives — macOS /bin/bash 3.2 has none to build");
  assert.match(read(join(LIB, "lanes.sh")), /func="\$\(reg_field "\$1" 2\)"/, "dispatch routes through the registry's function column");
});

test("every row carries a class the routers understand and a function the mirror defines", () => {
  const libs = readdirSync(LIB)
    .filter((file) => file.endsWith(".sh"))
    .map((file) => readFileSync(join(LIB, file), "utf8"))
    .join("\n");
  for (const row of rows()) {
    assert.ok(CLASSES.includes(row.klass), `${row.name} is in class ${row.klass}, which no router reads`);
    assert.equal(row.func, `step_${row.name}`, `${row.name} routes to ${row.func} — the mirror refuses any row that does not route to step_${row.name}`);
    assert.match(libs, new RegExp(`^${row.func}\\(\\) \\{`, "m"), `${row.name} names ${row.func}, which no library defines`);
    const emitter = row.hint.startsWith("@") ? row.hint.slice(1) : "";
    if (emitter) {
      assert.match(libs, new RegExp(`^${emitter}\\(\\) \\{`, "m"), `${row.name}'s hint names ${emitter}, which no library defines`);
    }
  }
});

test("the mirror's own lists are the registry's, in the registry's order", () => {
  const dir = mirror();
  try {
    assert.deepEqual(list(dir, ["--list"]).stdout.trim().split("\n"), steps());
    for (const klass of CLASSES) {
      assert.deepEqual(list(dir, ["--list", "--class", klass]).stdout.trim().split("\n"), classSteps(klass));
    }
    assert.equal(list(dir, ["--list", "--class", "nope"]).status, 2, "an unknown class is refused, never an empty run");
    assert.equal(list(dir, ["--class", "push"]).status, 2, "a class with no --list narrows nothing, so it is refused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a step added in one place is known to every router without touching another", () => {
  const dir = mirror();
  try {
    const registry = join(dir, ".github", "scripts", "verifylocallib", "steps.tsv");
    writeFileSync(registry, `${readFileSync(registry, "utf8")}brandnewstep\tpush\tstep_brandnewstep\tinstall the new tool\n`);
    const listed = list(dir, ["--list", "--class", "push"]).stdout.trim().split("\n");
    assert.ok(listed.includes("brandnewstep"), "a row appended to the registry must reach --list --class push");
    assert.deepEqual(listed.slice(0, -1), classSteps("push"), "the registry's order is preserved around the new row");
    const asked = list(dir, ["--only", "brandnewstep"]);
    assert.doesNotMatch(asked.stdout + asked.stderr, /unknown step/, "a new row must be a known step at once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a registry that cannot load refuses the run instead of passing it", () => {
  const dir = mirror();
  try {
    const registry = join(dir, ".github", "scripts", "verifylocallib", "steps.tsv");
    writeFileSync(registry, "zanity\tbinary\tstep_zanity\tinstall zanity\nbroken-row\n");
    const bad = list(dir, ["--only", "zanity", "--strict"]);
    assert.notEqual(bad.status, 0, "a registry row that is not four fields must refuse the run");
    assert.match(bad.stderr, /not four tab-separated fields/, "the refusal names the broken row");
    assert.equal(bad.stdout.trim(), "", "a refused load prints no run output");
    writeFileSync(registry, "zanity\t\tstep_zanity\tinstall zanity\n");
    const midEmpty = list(dir, ["--only", "zanity", "--strict"]);
    assert.notEqual(midEmpty.status, 0, "a row with an empty middle field must refuse the run, not shift its columns");
    assert.match(midEmpty.stderr, /not four tab-separated fields/, "the empty-field refusal names the row");
    writeFileSync(registry, "");
    const empty = list(dir, ["--only", "zanity", "--strict"]);
    assert.notEqual(empty.status, 0, "an empty registry declares no steps and must not pass");
    assert.match(empty.stderr, /declares no steps/, "the empty-registry refusal says so");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the hook's floor names are push steps, so the floor can never contradict the registry", () => {
  const floor = read(HOOK).match(/^PUSH_FLOOR="(.*)"$/m)[1].split(/\s+/);
  assert.ok(floor.length > 0, "the hook's floor must name something");
  for (const name of floor) {
    assert.ok(classSteps("push").includes(name), `${name} is the hook's floor but is not a push step`);
  }
});
