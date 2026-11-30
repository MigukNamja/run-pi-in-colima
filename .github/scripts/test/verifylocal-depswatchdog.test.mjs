/**
 * Seam: .github/scripts/verifylocallib/deps.sh run_hint_bounded — returning from a fast hint leaves
 * no watchdog process behind, however large VERIFY_DEPS_TIMEOUT_SECS is (#1233).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const deps = join(import.meta.dirname, "..", "verifylocallib", "deps.sh");

test("#1233: run_hint_bounded leaves no child process after a fast hint", () => {
  const secs = String(7000 + (process.pid % 1000));
  const r = spawnSync(
    "bash",
    ["-c", `. "${deps}"; run_hint_bounded true ${secs} "$(mktemp)"; echo "rc=$?"; sleep 0.3; pgrep -xf "sleep ${secs}" || echo none`],
    { encoding: "utf8" },
  );
  assert.match(r.stdout, /rc=0/);
  assert.match(r.stdout, /none\s*$/, `watchdog sleep leaked:\n${r.stdout}`);
});
