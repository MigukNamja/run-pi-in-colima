/**
 * Seam: .github/scripts/verifylocallib/deps.sh run_hint_bounded — returning from a fast hint leaves
 * no watchdog process behind, however large VERIFY_DEPS_TIMEOUT_SECS is (#1233).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { runCaptured } from "../../../harness/lib/runcaptured.mjs";
import { awaitCond } from "../../../harness/lib/awaitcond.mjs";
import { join } from "node:path";

const deps = join(import.meta.dirname, "..", "verifylocallib", "deps.sh");

test("#1233: run_hint_bounded leaves no child process after a fast hint", async () => {
  const secs = String(7000 + (process.pid % 1000));
  const r = await runCaptured(
    "bash",
    ["-c", `. "${deps}"; run_hint_bounded true ${secs} "$(mktemp)"; echo "rc=$?"`],
  );
  assert.match(r.stdout, /rc=0/);
  const leaked = () => spawnSync("pgrep", ["-xf", `sleep ${secs}`], { encoding: "utf8" }).stdout.trim();
  try {
    await awaitCond("the watchdog sleep to be gone", () => leaked() === "", { observe: leaked });
  } finally {
    for (const pid of leaked().split("\n").filter(Boolean)) process.kill(Number(pid), "SIGKILL");
  }
});
