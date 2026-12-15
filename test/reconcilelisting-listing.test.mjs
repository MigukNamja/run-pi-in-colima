import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_NAMES, LABELS, LIST, ROOT, SPARE, listing } from "./reconcilelisting-fixture.mjs";

test("the listing exists, is executable, parses as bash, and carries no comments", () => {
  assert.ok(statSync(LIST).mode & 0o111, "must be executable");
  const r = spawnSync("bash", ["-n", LIST], { encoding: "utf8" });
  assert.equal(r.status, 0, `bash -n must pass: ${r.stderr}`);
  const noC = spawnSync("node", [join(ROOT, "comment-gate", "src", "nocomments.mjs"), "check", LIST], { encoding: "utf8" });
  assert.equal(noC.status, 0, `nocomments gate must pass: ${noC.stdout}${noC.stderr}`);
});

test("the listing is paste-clean and fails soft: no -e/pipefail/ERR-trap abort paths, explicit cd degrade", () => {
  const s = listing();
  for (const banned of [" mv ", " rm ", " mkdir ", " cp ", " chmod ", " touch ", " tput ", "\\033", "\\x1b"]) {
    assert.ok(!s.includes(banned), `must not contain ${banned.trim()} — read-only, paste-clean output`);
  }
  assert.ok(!/\bset -e\b/.test(s), "no set -e — one surprise must cost one line, not the whole paste");
  assert.ok(!/pipefail/.test(s), "no pipefail — a no-match grep in a pipeline must not fail the line");
  assert.ok(!/trap /.test(s), "no ERR trap — nothing aborts the paste");
  assert.match(s, /script was moved/, "the repo-root degrade is explicit");
  for (const text of ["skipped (no repo root", "do not paste the raw file", "never paste docker inspect Env", "newer-than-.env:", "staged-newer-than-store:", "ABSENT-IN-BOTH", "unresolved-vs-store:"]) {
    assert.ok(s.includes(text), `fail-soft/degrade text must exist: ${text}`);
  }
  assert.match(s, /never re-run with bash -x/, "the header warns against xtrace — it would expand values");
});

test("the listing derives provider names and never hard-codes any key name", () => {
  const s = listing();
  assert.match(s, /refs_from_models\(\) \{/, "a models derivation helper exists");
  assert.match(s, /names_from_providers_json\(\) \{/, "a providers.json apiKeyEnv derivation helper exists");
  for (const n of [...FIXTURE_NAMES, SPARE, "GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY"]) {
    assert.ok(!s.includes(n), `must not hard-code ${n} — names are derived at runtime`);
  }
});

test("the listing prints every phase-1 label and a completion marker", () => {
  const s = listing();
  for (const l of LABELS) assert.ok(s.includes(l), `label ${l} must be printed`);
  assert.match(s, /LISTING-COMPLETE/);
});

test("every gh_value call is captured — the token value is never printed", () => {
  const s = listing();
  const calls = (s.match(/gh_value /g) || []).length;
  const captured = (s.match(/\$\(gh_value /g) || []).length;
  assert.equal(calls, captured, "gh_value only appears inside command substitutions");
});
