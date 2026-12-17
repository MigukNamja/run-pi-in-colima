import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HOOK, withPushgateRepo, push } from "./pushgate-fixtures.mjs";
test("#416: a secret finding blocks the push, and the allowlist route is named instead of a bypass", () => {
  withPushgateRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { FAKE_GITLEAKS_RC: "1" });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL secrets/);
    assert.match(r.out, /scoped\s+\[\[allowlists\]\] entry in \.gitleaks\.toml, never a bypass/);
  });
});

test("#416: a complexity regression blocks the push", () => {
  withPushgateRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { FAKE_NPM_RC: "1" });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL complexity/);
    assert.match(r.out, /--rebaseline is deliberate/);
  });
});

test("#416: a missing gitleaks blocks the push — with no runner there is no second chance", () => {
  withPushgateRepo((repo) => {
    rmSync(join(repo.bin, "gitleaks"));
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out, "a tool-less machine must not push unverified");
    assert.match(r.out, /FAIL secrets — the step cannot run here: install gitleaks/);
    assert.ok(!/SKIP secrets/.test(r.out), "a strict run never skips a gate it was asked for");
  });
});

test("#416: pushes with nothing to verify stay out of the way", () => {
  withPushgateRepo((repo) => {
    const clean = push(repo);
    assert.equal(clean.status, 0, clean.out);
    assert.match(clean.out, /pre-push: skipped — no commits ahead of origin\/main/);

    const head = repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const other = push(repo, `refs/heads/other ${"0".repeat(40)} refs/heads/other ${head}\n`);
    assert.equal(other.status, 0, other.out);
    assert.match(other.out, /pre-push: skipped — every pushed ref is a branch delete or a tag push/);
    const tag = push(repo, `refs/tags/v1 ${head} refs/tags/v1 ${"0".repeat(40)}\n`);
    assert.equal(tag.status, 0, tag.out);
    assert.match(tag.out, /pre-push: skipped — every pushed ref is a branch delete or a tag push/);
  });
});

test("#416: the hook is executable, delegating, and carries no bypass switch", () => {
  const src = readFileSync(HOOK, "utf8");
  assert.ok(src.startsWith("#!/usr/bin/env bash"));
  assert.match(src, /verify-local\.sh"/, "the hook delegates to the local mirror, not a copy of its commands");
  assert.match(src, /--strict "\$\{ONLY\[@\]\}"/, "the mirror runs strict: a missing tool fails instead of skipping");
  assert.ok(!/SKIP_GATE|REPOWISE_GATE|--no-verify|skip.*force/i.test(src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n")),
    "no environment switch may turn the floor off");
  assert.match(src, /git push --no-verify/, "the one real bypass is documented in the hook itself");
});

test("#835: the soft block is the hook's last output on a blocked push and on a clean one, and never changes the verdict", () => {
  const manyLines = Array.from({ length: 210 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
  withPushgateRepo((repo) => {
    repo.commit("a new long file", { "src/long.mjs": manyLines });
    const clean = push(repo);
    assert.equal(clean.status, 0, clean.out);
    assert.match(clean.out.trimEnd().split("\n").pop(), /^soft-limit: 1 unacknowledged, 0 acknowledged$/);
    assert.ok(clean.out.lastIndexOf("soft-limit: 1 unacknowledged, 0 acknowledged") > clean.out.lastIndexOf("repowise-gate"), "the block follows every other line");
  });
  withPushgateRepo((repo) => {
    repo.commit("a new long file", { "src/long.mjs": manyLines });
    const blocked = push(repo, "", { FAKE_GITLEAKS_RC: "1" });
    assert.equal(blocked.status, 1, blocked.out);
    assert.ok(blocked.out.lastIndexOf("soft-limit: 1 unacknowledged, 0 acknowledged") > blocked.out.lastIndexOf("push blocked"), "the block follows the refusal text");
    assert.match(blocked.out.trimEnd().split("\n").pop(), /^soft-limit: 1 unacknowledged, 0 acknowledged$/);
  });
});
