import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeBlockedLabel } from "../../src/afksync.mjs";
import { BRANCH, fixture, runSync } from "./afksyncrunner-kit.mjs";

test("#267 gated reconcile (suite red): refuses without landing; the captured suite output reaches the guide", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", "echo suite-explosion >&2; exit 3"], timeoutSecs: 10 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "no untested tree ever lands — main is untouched");
    assert.ok(h.rev(BRANCH), "the staging branch survives");
    assert.match(stderr, /the whole-tree gate's verify run \(CI=true npm run verify -- --all --strict\) failed/);
    assert.match(stderr, /no unverified tree ever lands/);
    assert.match(stderr, /suite-explosion/, "the captured suite output reaches the guide");
    assert.match(stderr, /repair session/);
  } finally {
    h.cleanup();
  }
});

test("#267 gated reconcile (hard bound): a wedged suite is killed at the timeout — a refusal, never a silent skip", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sleep", "30"], timeoutSecs: 2 };
    const t0 = Date.now();
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    const took = Date.now() - t0;
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.ok(took < 20000, `the bound must actually fire (took ${took}ms)`);
    assert.match(stderr, /exceeded the hard 2s bound/);
    assert.match(stderr, /AFK_TEST_TIMEOUT_SECS/);
    assert.ok(h.rev(BRANCH), "the staging branch survives the timeout refusal");
  } finally {
    h.cleanup();
  }
});

test("#267 gated reconcile (capability): an old git degrades to the plain refusal, naming the missing capability", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.30.1", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore);
    assert.match(stderr, /git 2\.38\+ \(merge-tree --write-tree\)/);
    assert.match(stderr, /2\.30\.1/);
  } finally {
    h.cleanup();
  }
});

test("#559 a fast-forward publish whose bash is 3.2 refuses as capability — a host short a tool, not a red suite", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", bashVersion: "3.2.57", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.equal(mergeBlockedLabel(r.kind), "ready-for-human", "a host missing its toolchain is a human's repair");
    assert.match(stderr, /bash 4\.2\+/);
    assert.match(stderr, /brew install bash/);
    assert.match(stderr, /3\.2\.57/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.ok(h.rev(BRANCH), "the staging branch survives the capability refusal");
  } finally {
    h.cleanup();
  }
});

test("#559 the non-fast-forward path meets the same bash check — one gateWholeTree serves both publishes", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", bashVersion: "3.2.57", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.match(stderr, /brew install bash/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.ok(h.rev(BRANCH), "the staging branch survives the capability refusal");
  } finally {
    h.cleanup();
  }
});
