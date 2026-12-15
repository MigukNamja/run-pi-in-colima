import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withPushgateRepo, push } from "./pushgate-fixtures.mjs";

const CEILING = "504 changed files exceeds the 300-file ceiling for a two-sided analysis.";
const STUB = [
  "#!/usr/bin/env bash",
  'printf \'repowise %s\\n\' "$*" >> "$FAKE_CALLS"',
  'printf \'%s\\n\' "${FAKE_REPOWISE_OUT:-}"',
  'exit "${FAKE_REPOWISE_RC:-0}"',
  "",
].join("\n");

function stubRepowise(repo, rc, out) {
  writeFileSync(join(repo.bin, "repowise"), STUB);
  chmodSync(join(repo.bin, "repowise"), 0o755);
  return { FAKE_REPOWISE_RC: String(rc), FAKE_REPOWISE_OUT: out ?? "" };
}

function change(repo) {
  repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
}

test("#2028: a clean ratchet lets the push through and is actually invoked", () => {
  withPushgateRepo((repo) => {
    change(repo);
    const r = push(repo, "", stubRepowise(repo, 0, "no worsened findings"));
    assert.equal(r.status, 0, r.out);
    assert.match(r.calls, /repowise health check origin\/main\.\.\.HEAD --fail-on worsened --fail-at high/, "the ratchet ran over exactly the pushed range");
    assert.doesNotMatch(r.out, /repowise-gate: (push blocked|skipped)/, "a clean ratchet is a pass, and the hook says nothing more");
  });
});

test("#2028: a range over repowise's ceiling is a named SKIP, not a finding and not a pass", () => {
  withPushgateRepo((repo) => {
    change(repo);
    const r = push(repo, "", stubRepowise(repo, 2, CEILING));
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /repowise-gate: skipped/, "the refusal is reported as the skip it is");
    assert.match(r.out, /A skip is not a pass/, "a ratchet that could not answer never reads as a clean one");
    assert.match(r.out, /verify-local\.sh --only health --strict/, "the skip names the command that does judge an over-ceiling range");
    assert.match(r.out, /two-sided analysis/, "repowise's own line is forwarded, not swallowed");
    assert.doesNotMatch(r.out, /push blocked/, "no finding was reported, so none may be claimed");
    assert.doesNotMatch(r.out, /introduces or worsens/, "the hook stops asserting a finding that was never printed");
  });
});

test("#2028: exit 2 WITHOUT the ceiling message still blocks — the skip keys on the message, never on the code", () => {
  withPushgateRepo((repo) => {
    change(repo);
    const r = push(repo, "", stubRepowise(repo, 2, "Error: no such option '--fail-on-worsened'"));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /repowise-gate: push blocked/, "a usage error is a broken gate, and a broken gate blocks rather than skips");
    assert.match(r.out, /no such option/, "the tool's own complaint is what the committer reads");
    assert.doesNotMatch(r.out, /repowise-gate: skipped/, "exit 2 alone must never buy a skip");
  });
});

test("#2028: a reported finding blocks and names the exit code that reported it", () => {
  withPushgateRepo((repo) => {
    change(repo);
    const r = push(repo, "", stubRepowise(repo, 1, "HIGH  cyclomatic complexity  src/app.mjs:4"));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /repowise-gate: push blocked/, "a real finding blocks exactly as before");
    assert.match(r.out, /exited 1/, "the code is named, so the next committer is not left guessing what 2 would have meant");
    assert.match(r.out, /HIGH {2}cyclomatic complexity {2}src\/app\.mjs:4/, "the finding's file and line are still forwarded above the refusal");
  });
});