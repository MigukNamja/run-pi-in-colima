import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { failureHarness, keptCaptures } from "./afksync-helpers.mjs";

test("e2e: wall + exit 1 → the guide appends to the human log and the console keeps the 1-line header", () => {
  const h = failureHarness({ wall: true, code: 1 });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /The AFK run's sync back onto main failed; your work is safe/);
    assert.match(r.stdout, /■ RUN END — sync failed/, "the sink echo's console view stays signal-shaped (#263) — the launcher-side echo prints on stdout");
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the guide BODY is log-only now (#263) — the console shows the header 1-liner");
    const log = readFileSync(join(h.dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
    assert.match(log, /git merge sandcastle\/20261021-120510-f63f43/);
    assert.match(log, /once the merge has landed/);
  } finally {
    h.cleanup();
  }
});

test("e2e: wall + exit 1 → the capture is kept and named, and the rc is preserved", () => {
  const h = failureHarness({ wall: true, code: 1 });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /captured run output kept at .+\/capture/);
    assert.ok(keptCaptures(h.dir).length === 1, "exactly one capture dir is kept");
    assert.ok(existsSync(join(h.dir, "tmp", keptCaptures(h.dir)[0], "capture")), "the capture file itself survives");
    assert.ok(existsSync(join(h.dir, "tmp", keptCaptures(h.dir)[0], "capture")) && readFileSync(join(h.dir, "tmp", keptCaptures(h.dir)[0], "capture"), "utf8").includes("SyncError: Merge of"), "the capture carries the wall");
  } finally {
    h.cleanup();
  }
});

test("e2e: wall + exit 0 → the guide still lands (the scan is not gated on failure — no silent-dead mode; header on console, body in the log)", () => {
  const h = failureHarness({ wall: true, code: 0 });
  try {
    const r = h.run();
    assert.equal(r.status, 0);
    assert.match(r.stderr, /The AFK run's sync back onto main failed/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the guide body is log-only (#263)");
    const log = readFileSync(join(h.dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
  } finally {
    h.cleanup();
  }
});

test("e2e: wall + exit 130 → quiet passthrough, no guide, rc 130 preserved", () => {
  const h = failureHarness({ wall: true, code: 130 });
  try {
    const r = h.run();
    assert.equal(r.status, 130);
    assert.ok(!r.stderr.includes("Preserved branch"), "Ctrl-C is not a failure to explain");
    assert.ok(keptCaptures(h.dir).length === 0, "the capture dir is cleaned up on interrupt");
  } finally {
    h.cleanup();
  }
});

test("e2e: no wall + exit 1 → the single pointer line, no invented guide, rc 1 preserved", () => {
  const h = failureHarness({ wall: false, code: 1 });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /AFK run finished — exit 1 \(details: \.sandcastle\/logs\/afk\.log\)/);
    assert.ok(!r.stderr.includes("Preserved branch"), "no guide for a non-sync failure");
    assert.ok(keptCaptures(h.dir).length === 0, "the capture dir is cleaned up when nothing matched");
  } finally {
    h.cleanup();
  }
});

test("#2108: the launcher's tracker call resolves to the harness's gh stub, and the run that reaches it carries no GitHub credential", () => {
  const h = failureHarness({ wall: true, code: 1 });
  try {
    h.run();
    const log = join(h.dir, "gh.calls");
    assert.ok(existsSync(log), `the harness's gh stub recorded no call — without an executable gh stub ahead of the host's on the harness PATH, the launcher's title fetch falls through to the authenticated gh and the suite depends on the network and on live credentials`);
    const calls = readFileSync(log, "utf8").trim().split("\n");
    assert.ok(
      calls.some((c) => c.startsWith("issue list") && c.includes("--label ready-for-agent")),
      "the call the stub recorded is the launcher's launch-time title fetch",
    );
    assert.equal(
      calls.filter((c) => c.endsWith(`config=${join(h.dir, "ghconfig")}\tcreds=unset`)).length,
      calls.length,
      `every gh the run reached saw the harness's own config dir and no credential — a call that escaped the stub could not authenticate, let alone write to the tracker; the recorded lines were: ${calls.join(" | ")}`,
    );
  } finally {
    h.cleanup();
  }
});

test("e2e: MERGE_HEAD at launch → the preflight refuses BEFORE the run (the guide's step-0 mid-merge branch stays unit-pinned)", () => {
  const h = failureHarness({ wall: true, code: 1, midMerge: true });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /merge is already in progress/);
    assert.match(r.stderr, /git merge --abort/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the run never happened — no wall, no guide");
  } finally {
    h.cleanup();
  }
});

test("e2e: dirty clone at launch → the preflight refuses BEFORE the run (the #158 root cause, end to end)", () => {
  const h = failureHarness({ wall: true, code: 1 });
  writeFileSync(join(h.dir, "tracked.txt"), "committed work\n");
  execSync("git add tracked.txt && git -c user.email=t@t -c user.name=t commit -q -m work", { cwd: h.dir, stdio: "ignore" });
  writeFileSync(join(h.dir, "tracked.txt"), "in-flight work\n");
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /uncommitted changes/);
    assert.match(r.stderr, /commit or stash/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the run never happened — nothing to strand");
  } finally {
    h.cleanup();
  }
});

test("e2e: wall on STDOUT (fd uncertainty belt) → scan still catches it (guide: header on console, body in the log)", () => {
  const h = failureHarness({ wall: true, code: 1, fd: 1 });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /The AFK run's sync back onto main failed/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the guide body is log-only (#263)");
    const log = readFileSync(join(h.dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
  } finally {
    h.cleanup();
  }
});
