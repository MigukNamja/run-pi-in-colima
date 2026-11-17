/**
 * the sandbox setup hook: forwarded into run(), bounded, always exits 0, a caller-supplied hooks wins
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ROOT, fixture, fakeGh, runQ,
  capturingRun, writeStatus, statusAt,
} from "./afkqueue-helpers.mjs";

test("#508 setup: runQueue forwards the sandbox setup hook into run(), the command is bounded and always exits 0, and a caller-supplied hooks wins", async () => {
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
    assert.match(cmd, /\|\| true$/, "a missing or failing script must not abort setup — the worst case is the AFK setup status-unavailable line, never a dead session");
    const script = readFileSync(resolve(ROOT, "afk-run", "src", "sandbox-setup.sh"), "utf8");
    assert.match(script, /safeinstall\.sh linux ci --no-audit --no-fund --loglevel=error --fetch-retries=3/, "the install command itself");
    const inner = script.match(/timeout (\d+) bash bin\/lib\/safeinstall\.sh linux ci/);
    assert.ok(inner, "the install runs under an inner timeout bound");
    assert.match(script, /\/home\/agent\/outbox\/setup-status\.txt/, "the status file path is the outbox mount");
    assert.match(script.trimEnd(), /exit 0$/, "the wrapper's terminal exit is 0 — fail-soft, never aborting setup");
    assert.ok(Number(inner[1]) * 1000 < hook.timeoutMs, "the inner bound must fire strictly before the outer timeoutMs, or no marker is ever written");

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
