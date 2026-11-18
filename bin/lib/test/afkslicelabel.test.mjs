import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODULE } from "../../../harness/lib/afkslicefixture.mjs";

function runLabelCase(dir, tracker, ghBody) {
  writeFileSync(join(dir, "gh"), `#!/bin/sh\n${ghBody}\n`);
  chmodSync(join(dir, "gh"), 0o755);
  const script = [
    "set -euo pipefail",
    'info() { printf "%s\\n" "INFO: $*"; }',
    'warn() { printf "%s\\n" "WARN: $*"; }',
    `source ${JSON.stringify(MODULE)}`,
    `afkslice_ensure_sandcastle_label ${JSON.stringify(tracker)}`,
  ].join("\n");
  return spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
}

test("#216: label exists (gh api 200) — info only, create never runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "afk-label-"));
  try {
    const r = runLabelCase(dir, "github-issues", `
      case "$1" in
        api) exit 0 ;;
        *) echo "create must not run" >&2; exit 9 ;;
      esac`);
    assert.equal(r.status, 0, `must not die: ${r.stderr}`);
    assert.match(r.stdout, /INFO: GitHub label 'Sandcastle' already exists/);
    assert.ok(!r.stdout.includes("created GitHub label"), "create must not run when the label exists");
    assert.ok(!r.stdout.includes("WARN:"), "no warning when the label exists");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#216: label absent, create succeeds — created, no warning", () => {
  const dir = mkdtempSync(join(tmpdir(), "afk-label-"));
  try {
    const r = runLabelCase(dir, "github-issues", `
      case "$1" in
        api) exit 1 ;;
        label) exit 0 ;;
        *) exit 9 ;;
      esac`);
    assert.equal(r.status, 0, `must not die: ${r.stderr}`);
    assert.match(r.stdout, /INFO: created GitHub label 'Sandcastle'/);
    assert.ok(!r.stdout.includes("WARN:"), "no warning on a clean create");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#216: label absent, create fails — warning carries gh's real stderr AND the GH_TOKEN hint", () => {
  const dir = mkdtempSync(join(tmpdir(), "afk-label-"));
  try {
    const r = runLabelCase(dir, "github-issues", `
      case "$1" in
        api) exit 1 ;;
        label) echo "gh: Could not resolve to a Repository (out-of-scope PAT)" >&2; exit 1 ;;
        *) exit 9 ;;
      esac`);
    assert.equal(r.status, 0, `best-effort: warn, never die: ${r.stderr}`);
    assert.match(r.stdout, /WARN: could not create GitHub label 'Sandcastle': gh: Could not resolve to a Repository \(out-of-scope PAT\)/,
      "the warning must surface gh's swallowed stderr (#216's core defect)");
    assert.match(r.stdout, /overrides keyring auth — check with: env -u GH_TOKEN gh label list/,
      "the remedy must be self-contained: the check that proves/disproves the override");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#216: non-github-issues tracker — the step is a silent no-op (gh never called)", () => {
  const dir = mkdtempSync(join(tmpdir(), "afk-label-"));
  try {
    const r = runLabelCase(dir, "custom", `echo "gh must not run" >&2; exit 9`);
    assert.equal(r.status, 0, `silent no-op: ${r.stderr}`);
    assert.equal(r.stdout, "", "no info, no warning, no gh call");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

