/**
 * Seam: .github/scripts/test/verifylocal-healthbin.test.mjs — how the health step finds its repowise: an
 * executable REPOWISE_BIN replaces the PATH search and the pinned venv is never
 * consulted, and the pinned-venv fallback runs $HOME/.local/repowise-venv/bin when PATH
 * has none (#536). Since #682 the found tool runs both invocations — ratchet, then floor.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASH, run, withFakeRepowise, minimalPathDir } from "./verifylocal-helpers.mjs";

test("#536: an executable REPOWISE_BIN replaces the search — PATH and the pinned venv are never consulted", () => {
  withFakeRepowise(
    (dir, args, runHealth) => {
      const venvLog = join(dir, "venv-args.log");
      writeFileSync(venvLog, "");
      const home = mkdtempSync(join(tmpdir(), "verifylocal-venvhome-"));
      const venvBin = join(home, ".local", "repowise-venv", "bin");
      mkdirSync(venvBin, { recursive: true });
      writeFileSync(
        join(venvBin, "repowise"),
        `#!${BASH}\nprintf '%s\\n' "$@" >> ${JSON.stringify(venvLog)}\nexit 0\n`,
        { mode: 0o755 },
      );
      const green = join(dir, "green-repowise");
      writeFileSync(
        green,
        `#!${BASH}\nprintf '%s\\n' "$@" >> "$FAKE_RW_LOG"\nexit 0\n`,
        { mode: 0o755 },
      );
      try {
        const r = runHealth({ REPOWISE_BIN: green, HOME: home, VERIFY_HEAD: "feature" });
        assert.equal(r.status, 0, `the override must run the health step, got:\n${r.out}`);
        assert.match(r.stdout, /PASS health/);
        const argv = args();
        assert.equal(argv.length, 14, `the bin override runs the same two invocations as a found tool (#682), got:\n${argv.join(" ")}`);
        assert.deepEqual(argv.slice(0, 7), ["health", "check", "main...feature", "--fail-on", "worsened", "--fail-at", "high"]);
        assert.match(argv.slice(7).join(" "), /^health check [0-9a-f]{40}\.\.[0-9a-f]{40} --fail-on introduced --fail-at medium$/);
        assert.equal(readFileSync(venvLog, "utf8"), "", "the pinned-venv candidate must not run once REPOWISE_BIN is set");
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
    1,
  );
});

test("#536: the pinned-venv fallback runs a repowise at $HOME/.local/repowise-venv/bin when PATH has none", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const home = mkdtempSync(join(tmpdir(), "verifylocal-venvhome-"));
    const venvBin = join(home, ".local", "repowise-venv", "bin");
    mkdirSync(venvBin, { recursive: true });
    writeFileSync(
      join(venvBin, "repowise"),
      `#!${BASH}\nprintf '%s\\n' "$@" >> "$FAKE_RW_LOG"\nexit 0\n`,
      { mode: 0o755 },
    );
    const scratch = minimalPathDir();
    try {
      const r = runHealth({ PATH: scratch, HOME: home, VERIFY_HEAD: "feature" });
      assert.equal(r.status, 0, `the venv fallback must run the health step, got:\n${r.out}`);
      assert.match(r.stdout, /PASS health/);
      const argv = args();
      assert.equal(argv.length, 14, `the venv fallback runs the same two invocations as a found tool (#682), got:\n${argv.join(" ")}`);
      assert.deepEqual(argv.slice(0, 7), ["health", "check", "main...feature", "--fail-on", "worsened", "--fail-at", "high"]);
      assert.match(argv.slice(7).join(" "), /^health check [0-9a-f]{40}\.\.[0-9a-f]{40} --fail-on introduced --fail-at medium$/);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

