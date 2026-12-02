import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("step_secrets scans BASE..HEAD_REF, not the checked-out HEAD", () => {
  const sh = `source .github/scripts/verifylocallib/steps.sh
f() { printf '%s\\n' "$*"; }
find_gitleaks() { echo f; }
BASE=aaa HEAD_REF=bbb step_secrets`;
  const r = spawnSync("bash", ["-c", sh], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /--log-opts aaa\.\.bbb \./);
});
