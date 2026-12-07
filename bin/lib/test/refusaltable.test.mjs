import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const HOME = "bin/lib/launcherlib.sh";

const SENTENCES = {
  SENT_REINIT_SHIPS_LIBS: "SENT_REINIT_SHIPS_LIBS='re-run bin/init-repo.sh (the installer ships it next to the launchers).'",
  SENT_RUN_TO_PROVISION: "SENT_RUN_TO_PROVISION='run bin/init-repo.sh to provision.'",
};

const gitGrepFiles = (pattern) => {
  try {
    return execFileSync("git", ["grep", "-l", "-e", pattern], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .sort();
  } catch (err) {
    assert.equal(err.status, 1, `git grep failed: ${err.stderr}`);
    return [];
  }
};

test("#1405 each launcher sentence is defined in exactly one tracked file — the shipped-static library", () => {
  for (const [name, assignment] of Object.entries(SENTENCES)) {
    const definers = gitGrepFiles(`^${name}=`);
    assert.deepEqual(
      definers,
      [HOME],
      `${name} must have exactly one definition, in ${HOME} — a second defining file is the #1405 duplication returning; ${HOME} is shipped-static, so the definition can never drift from the shipped library`,
    );
    const lib = readFileSync(resolve(ROOT, HOME), "utf8");
    assert.ok(lib.includes(assignment), `${HOME} must carry the assignment byte-exactly: ${assignment}`);
  }
});

test("#1405 no render placeholder token survives anywhere in the tracked tree", () => {
  const carriers = gitGrepFiles(`__${"SENT_"}`);
  assert.deepEqual(
    carriers,
    [],
    `the render step is gone — the launchers are copied shipped files, so a render placeholder token can only be a regression: ${carriers.join(", ")}`,
  );
});

test("#1405 the render table is gone", () => {
  assert.ok(!existsSync(resolve(ROOT, "bin", "lib", "sentences.sh")), "bin/lib/sentences.sh must not come back — bin/lib/launcherlib.sh is the one home of the launcher sentences (#1405)");
});
