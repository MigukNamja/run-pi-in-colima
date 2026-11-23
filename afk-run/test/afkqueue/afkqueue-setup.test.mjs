/**
 * the sandbox setup hook: forwarded into run(), fail-fast, a caller-supplied hooks wins
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ROOT, fixture, fakeGh, runQ,
  capturingRun, writeStatus, statusAt,
} from "./afkqueue-helpers.mjs";

test("#508 setup: runQueue forwards the sandbox setup hook into run(), the command is fail-fast, and a caller-supplied hooks wins", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => h.commitStaging("#508: work") });
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    const hook = run.captured[0].hooks?.sandbox?.onSandboxReady?.[0];
    assert.equal(typeof hook?.command, "string", "hooks.sandbox.onSandboxReady[0].command is forwarded — presence alone is not enough");
    const cmd = hook.command;
    assert.ok(!cmd.includes("\n"), "the hook command is one line — every line of it is echoed into the raw run log (#524) and a multi-line command dumps the whole script there");
    assert.match(cmd, /^bash afk-run\/src\/sandbox-setup\.sh/, "the command invokes the tracked script the worktree carries — #524 moved the body out of the hook definition");
    assert.doesNotMatch(cmd, /\|\| true/, "a failed verification must abort setup — the run never limps on without its baked dependencies");
    const script = readFileSync(resolve(ROOT, "afk-run", "src", "sandbox-setup.sh"), "utf8");
    assert.doesNotMatch(script, /npm|curl|safeinstall/, "the setup downloads and installs nothing");
    assert.match(script, /\/opt\/afk-deps/, "the baked tree is the image's");
    assert.match(script, /\/home\/agent\/outbox\/setup-status\.txt/, "the status file path is the outbox mount");

    const custom = { sandbox: { onSandboxReady: [{ command: "true", timeoutMs: 1 }] } };
    const run2 = capturingRun({ handler: () => h.commitStaging("#508: work") });
    await runQ(h, { gh: fakeGh({ issues: [{ number: 509, title: "t" }] }), run: run2, hooks: custom });
    assert.equal(run2.captured[0].hooks, custom, "a caller-supplied hooks wins over the default");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: a successful install's marker surfaces as exactly one AFK setup line and is consumed", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => {
      writeStatus(h, "ok in 62s\n");
      h.commitStaging("#508: work");
    } });
    const { out } = await runQ(h, { gh, run });
    assert.equal((out.match(/AFK setup: ok in 62s/g) ?? []).length, 1, "the log carries the line exactly once");
    assert.ok(!existsSync(statusAt(h)), "the marker is gone after reading");
  } finally {
    h.cleanup();
  }
});

test("#508 setup: an install failure and the inner timeout surface their named lines", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 508, title: "t" }] });
    const run = capturingRun({ handler: () => {
      writeStatus(h, "failed after 41s: npm error code ENOTFOUND\n");
      h.commitStaging("#508: work");
    } });
    const { out } = await runQ(h, { gh, run });
    assert.match(out, /AFK setup: failed after 41s: npm error code ENOTFOUND\n/);

    const run2 = capturingRun({ handler: () => {
      writeStatus(h, "failed after 240s: install timed out\n");
      h.commitStaging("#508: work");
    } });
    const second = await runQ(h, { gh: fakeGh({ issues: [{ number: 509, title: "t" }] }), run: run2 });
    assert.match(second.out, /AFK setup: failed after 240s: install timed out\n/, "exit code 124 reads as the inner timeout, not a generic failure");
  } finally {
    h.cleanup();
  }
});

test("#896 setup: baked dependencies are verified against the lockfile hash and a mismatch fails fast with the rebuild remedy", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { createHash } = await import("node:crypto");
  const { spawnSync } = await import("node:child_process");
  const dir = mkdtempSync(resolve(tmpdir(), "setup896-"));
  try {
    const lock = '{"lockfileVersion":3}\n';
    writeFileSync(resolve(dir, "package-lock.json"), lock);
    const deps = resolve(dir, "deps");
    const status = resolve(dir, "status.txt");
    const go = () => spawnSync("bash", [resolve(ROOT, "afk-run", "src", "sandbox-setup.sh"), "--deps-dir", deps, status], { cwd: dir, encoding: "utf8" });
    let r = go();
    assert.equal(r.status, 1, "missing baked dependencies fail");
    assert.match(r.stderr, /Remedy: rebuild the AFK image on the host: bin\/afk\.sh --rebuild/);
    assert.match(readFileSync(status, "utf8"), /^failed after \d+s: no baked dependencies/);
    mkdirSync(resolve(deps, "node_modules"), { recursive: true });
    writeFileSync(resolve(deps, "lockfile-sha256"), "deadbeef\n");
    r = go();
    assert.equal(r.status, 1, "a hash mismatch fails");
    assert.match(r.stderr, /baked dependencies are for lockfile deadbeef/);
    writeFileSync(resolve(deps, "lockfile-sha256"), `${createHash("sha256").update(lock).digest("hex")}\n`);
    r = go();
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(status, "utf8"), /^ok in \d+s$/);
    assert.ok(existsSync(resolve(dir, "node_modules")), "the worktree links the baked tree");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
