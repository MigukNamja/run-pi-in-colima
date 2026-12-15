import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRANCH, makeAfksyncrunnerFixture, runSync } from "./afksyncrunner-kit.mjs";

describe("#558 a timed-out whole-tree gate names where every domain stood and keeps the evidence reachable", () => {
  let h, mainBefore, tip, ran;
  before(async () => {
    h = makeAfksyncrunnerFixture();
    h.commitOn();
    mainBefore = h.rev("main");
    tip = h.rev(BRANCH);
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: [
        "sh",
        "-c",
        [
          "echo '   RUN  host — every domain (--all)'",
          "echo '   RUN  afk-run — every domain (--all)'",
          "echo '   RUN  herdr — every domain (--all)'",
          "echo '   RUN  comment-gate — every domain (--all)'",
          "echo '   RUN  contract group — 10 always-run cross-domain pins'",
          "echo '   PASS host — node --test test/'",
          "echo '   FAIL afk-run — node --test afk-run/test/ exited 1'",
          "echo 'domains: contract group progressing — 15s elapsed, 2048 B captured since the previous line'",
          "echo 'domains: herdr still running — 12s elapsed, no output for 12s'",
          "echo '   PASS comment-gate — node --test comment-gate/test/'",
          "mkdir -p \"$(dirname \"$VERIFY_LOG\")\" && printf '%s\\n' '# contract: node --test bin/test/afkslice.test.mjs' > \"$VERIFY_LOG\"",
          "sleep 30",
        ].join("; "),
      ],
      timeoutSecs: 1,
    };
    ran = await runSync(h, { suiteGate: gate });
  });
  after(() => h?.cleanup());

  it("refuses as a suite refusal at the bound", () => {
    assert.equal(ran.r.outcome, "refused", `stderr: ${ran.stderr}`);
    assert.equal(ran.r.kind, "suite", `stderr: ${ran.stderr}`);
    assert.match(ran.stderr, /exceeded the hard 1s bound/);
    assert.match(ran.stderr, /AFK_TEST_TIMEOUT_SECS/);
  });

  it("names where each domain stood when the verify run was killed", () => {
    assert.match(ran.stderr, /^ {4}Where each domain stood when the verify run was killed:$/m);
    assert.match(ran.stderr, /^ {8}host\s+finished — PASS$/m);
    assert.match(ran.stderr, /^ {8}afk-run\s+finished — FAIL$/m);
    assert.match(ran.stderr, /^ {8}comment-gate\s+finished — PASS$/m);
    assert.match(
      ran.stderr,
      /^ {8}herdr\s+still running at the kill — last progress mark 12s elapsed$/m,
      `the quiet line must serve as the wedged domain's last mark:\n${ran.stderr}`,
    );
    assert.match(ran.stderr, /^ {8}contract group\s+still running at the kill — last progress mark 15s elapsed$/m, `the unfinished domain is named with its last mark:\n${ran.stderr}`);
  });

  it("keeps the captured and durable gate logs and publishes nothing", () => {
    const kept = ran.stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+\.log)/);
    assert.ok(kept, `the refusal names the kept captured log:\n${ran.stderr}`);
    assert.ok(existsSync(join(h.dir, ".sandcastle", "logs", kept[1])), "the captured gate log still exists at assertion time");
    const durable = ran.stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+)\/ \(verify-local\.log/);
    assert.ok(durable, `the refusal names the durable per-domain TAP directory:\n${ran.stderr}`);
    assert.ok(existsSync(join(h.dir, ".sandcastle", "logs", durable[1], "verify-local.log")), "the durable TAP directory and its merged stream still exist at assertion time");
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives the timeout refusal");
  });
});

test("#558 a green whole-tree gate leaves no gate-evidence directory behind — the pass record alone survives", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: [
        "sh",
        "-c",
        `mkdir -p "$(dirname "$VERIFY_LOG")" && printf '%s\\n' '# host: ok' > "$VERIFY_LOG"`,
      ],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(rec.tip, tip, "the pass record is written as before");
    const leftovers = h.sh("ls -A .sandcastle/logs 2>/dev/null || true").stdout.trim();
    assert.equal(leftovers, "coverage-capture", `no gate-evidence directory survives a green run — only #654's capture basis persists by design (the coverage gate scores it and later landings reuse it):\n${leftovers}`);
    const gateDirs = h.sh("ls -A .sandcastle/logs/coverage-capture 2>/dev/null || true").stdout.trim();
    assert.ok(!gateDirs.includes("gate-"), "no per-gate evidence directory is left behind");
    const tmp = h.sh("ls -A tmp 2>/dev/null | wc -l").stdout.trim();
    assert.equal(tmp, "0", "the throwaway worktree and its log are removed as before");
  } finally {
    h.cleanup();
  }
});

test("#594 the whole-tree gate creates its durable evidence directory before the verify run — a verify script that writes straight into it works", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: [
        "sh",
        "-c",
        [
          `printf '%s\\n' '# host: red' > "$VERIFY_LOG.host-0.log"`,
          `printf '%s\\n' '# host: red' > "$VERIFY_LOG"`,
          "exit 1",
        ].join("; "),
      ],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    const durable = stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+)\/ \(verify-local\.log/);
    assert.ok(durable, `the refusal names the durable per-domain TAP directory the gate created:\n${stderr}`);
    assert.ok(
      existsSync(join(h.dir, ".sandcastle", "logs", durable[1], "verify-local.log.host-0.log")),
      "the domain TAP the verify script wrote without making a directory survives the throwaway worktree's removal",
    );
    assert.equal(h.rev("main"), mainBefore, "nothing published");
  } finally {
    h.cleanup();
  }
});
