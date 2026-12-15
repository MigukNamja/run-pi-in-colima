import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EXPECTED_SHIPPED, INSTALLER } from "./shippedmanifest-fixture.mjs";
import { AFK_SHIPGATE, CLEAN, MODULE, PHASE, README, ROOT } from "./shippedmanifest-helpers.mjs";

test("manifest is defined exactly once and matches the shipped set (#59, #152 C1)", () => {
  const src = readFileSync(MODULE, "utf8");
  const defs = [...src.matchAll(/^SHIPMANIFEST_ENTRIES=\(/gm)];
  assert.equal(defs.length, 1, "the shipped set must be defined exactly once, in bin/lib/slice/shipmanifest.sh");
  const m = src.match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m);
  assert.ok(m, "SHIPMANIFEST_ENTRIES array must be closed by a lone ) at column 0");
  const entries = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...entries].sort(), [...EXPECTED_SHIPPED].sort(), "manifest entries drifted from the shipped set");
  assert.equal(new Set(entries).size, entries.length, "manifest must not contain duplicate entries");
  for (const e of entries) {
    assert.ok(!e.startsWith(".sandcastle/"), `manifest is for files OUTSIDE .sandcastle/ — found ${e}`);
  }
});

test("#152 C1 the writer IS the manifest — the launchers are written by the phase as copied shipped files (#1405)", () => {
  const src = readFileSync(PHASE, "utf8");
  for (const f of EXPECTED_SHIPPED) {
    if (f.startsWith("bin/lib/")) continue;
    assert.ok(
      new RegExp(`cp [^\n]*${f.replace(/\./g, "\\.")}\\b`).test(src),
      `${f} is in the manifest but no phase writes it`,
    );
  }
});

test("#597 every lib the launcher templates source, transitively, is shipped to a provisioned repo", () => {
  const entries = new Set([...readFileSync(MODULE, "utf8").match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const depsOf = (file) => {
    const src = readFileSync(join(ROOT, file), "utf8");
    const deps = [];
    for (const m of src.matchAll(/source\s+"?\$(?:[A-Z_]+_DIR|SCRIPT_DIR\/lib)\/([\w.-]+\.sh)"?/g)) deps.push(`bin/lib/${m[1]}`);
    for (const m of src.matchAll(/source\s+(bin\/lib\/[\w.-]+\.sh)/g)) deps.push(m[1]);
    return deps;
  };
  const seen = new Set();
  const queue = ["bin/lib/slice/tpl/tui.sh.tpl", "bin/lib/slice/tpl/afk.sh.tpl"];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const dep of depsOf(file)) {
      assert.ok(existsSync(join(ROOT, dep)), `${file} sources ${dep}, which does not exist — the launcher would exit on a missing-lib guard`);
      assert.ok(
        entries.has(dep),
        `${file} sources ${dep}, which is not in SHIPMANIFEST_ENTRIES — a provisioned repo never receives it, so every launch there dies at the source guard (#597)`,
      );
      queue.push(dep);
    }
  }
  assert.ok(seen.has("bin/lib/advisorstage.sh"), "the closure walk must reach the shipped advisor promotion module — a scanner that matches no source idiom proves nothing");
});
test("the shipped set has one definition; the clean leg consumes the module (#152 C1)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.ok(!/^SHIPPED_FILES=\(/m.test(src), "init-repo must not define the shipped set — one owner: bin/lib/slice/shipmanifest.sh");
  assert.ok(
    /^source "\$SCRIPT_DIR\/lib\/slice\/shipmanifest\.sh" \|\| \{ printf '%s\\n' "ERROR: missing/m.test(src),
    "init-repo must source shipmanifest.sh with the hard-exit guard (the clean leg's safety depends on it)",
  );
  const csrc = readFileSync(CLEAN, "utf8");
  assert.ok(csrc.includes("shipmanifest_present"), "the --clean confirm gate must consume the module");
  assert.ok(csrc.includes("shipmanifest_remove"), "the --clean removal leg must consume the module");
});

test("all three consumers read the one owner, not hand-copied lists (#59, #152 C1)", () => {
  const lsrc = readFileSync(PHASE, "utf8");
  const asrc = readFileSync(AFK_SHIPGATE, "utf8");
  const csrc = readFileSync(CLEAN, "utf8");
  assert.ok(lsrc.includes("shipmanifest_verify"), "the launchers phase's verify loop must call shipmanifest_verify");
  assert.ok(asrc.includes("shipmanifest_ship"), "the AFK slice's ship step must call shipmanifest_ship");
  assert.ok(
    csrc.includes("shipmanifest_present") && csrc.includes("shipmanifest_remove"),
    "the clean leg (gate + removal) must consume the module — no hand-copied shipped list",
  );
  const loops = lsrc + asrc + csrc + readFileSync(INSTALLER, "utf8");
  assert.ok(
    !/for f in \$\{SHIPPED_FILES\[@\]/.test(loops),
    "the manifest array loops must be gone — the module owns iteration",
  );
  assert.ok(!/for L in bin\/afk\.sh bin\/tui\.sh/.test(loops), "the hand-copied launcher removal list must stay gone (manifest is the removal list)");
  assert.ok(!/rm -f bin\/lib\/envcheck\.sh/.test(loops), "the hand-copied envcheck removal must stay gone (manifest is the removal list)");
});

test("the docs defer to the module as the single owner — stale enumerations gone (#152 C1)", () => {
  const lsrc = readFileSync(PHASE, "utf8");
  const readme = readFileSync(README, "utf8");
  assert.ok(lsrc.includes("shipmanifest.sh"), "launchers.sh's header must point at shipmanifest.sh as the shipped-set owner");
  assert.ok(
    !/envcheck\/herdrrelease\/imagebuild/.test(lsrc),
    "the stale 3-of-6 enumeration in launchers.sh's header must be gone (a subset list is exactly the drift class)",
  );
  assert.ok(readme.includes("shipmanifest.sh"), "README must point at shipmanifest.sh as the authoritative shipped set");
  assert.ok(
    !/envcheck\.sh, herdrrelease\.sh/.test(readme),
    "the stale 2-of-6 enumeration in README must be gone (a subset list is exactly the drift class)",
  );
});

