import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, makeAfksyncrunnerFixture, runSync } from "./afksyncrunner-kit.mjs";
import { plantSuitePass } from "./afksyncrunner-kit2.mjs";

test("#605 a stale pass with a different tree forces a rerun on the rebase path — a rewritten tree can never inherit a stale pass", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn("shared.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const stagingTree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`], timeoutSecs: 5 };
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), JSON.stringify({ tip: "f".repeat(40), head: mainBefore, tree: stagingTree, testedAt: "2026-01-01T00:00:00.000Z" }));
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase");
    assert.equal(readFileSync(marksPath, "utf8").trim().split("\n").length, 1, "the gate re-ran — the recorded tree is the pre-rebase tree, not the rebased one");
    assert.equal(readFileSync(marksPath, "utf8").trim().split("\n")[0], h.git(["rev-parse", "main^{tree}"]).stdout.trim(), "the rerun judged the rebased tree");
  } finally {
    h.cleanup();
  }
});

test("#663 a reused whole-tree pass never skips the capture: a missing capture record triggers the top-up in its own worktree, and the verify run stays skipped", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    plantSuitePass(h, { tip, head: h.rev("main"), tree });
    const suiteMarks = join(h.dir, "suite-marks.txt");
    const captureMarks = join(h.dir, "capture-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf 'y\\n' >> ${suiteMarks}`],
      captureArgv: ["sh", "-c", `printf 'x\\n' >> ${captureMarks}; node fake-capture.cjs`],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.match(stderr, /reuses the recorded whole-tree pass/);
    assert.match(stderr, /capturing coverage first/);
    assert.match(stderr, /no capture record exists for the judged tree/);
    assert.match(stderr, /the verify run is not re-run — the recorded pass stands/);
    assert.equal(existsSync(suiteMarks), false, "the verify run never re-ran — the recorded pass stands");
    assert.equal(existsSync(captureMarks), true, "the capture steps ran — the top-up produced the basis the coverage gate scores");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "logs", "coverage-capture", `${tree}.json`), "utf8"));
    assert.equal(rec.tree, tree, "the top-up's record is keyed to the judged tree");
    assert.match(rec.capturedIn, /tmp[/\\]afk-recapture-/, "the record names the throwaway worktree the capture ran in, never the host-tree root");
  } finally {
    h.cleanup();
  }
});

test("#663 a reused pass whose capture record is keyed to another tree triggers the top-up with the stale-capture why, and the fresh record replaces the basis", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    plantSuitePass(h, { tip, head: h.rev("main"), tree });
    const capDir = join(h.dir, ".sandcastle", "logs", "coverage-capture");
    mkdirSync(capDir, { recursive: true });
    writeFileSync(join(capDir, `${tree}.json`), JSON.stringify({ tree: "f".repeat(40), tip: "f".repeat(40), head: null, testedAt: "2026-01-01T00:00:00.000Z" }));
    writeFileSync(join(capDir, `${tree}.info`), "");
    const captureMarks = join(h.dir, "capture-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["true"],
      captureArgv: ["sh", "-c", `printf 'x\\n' >> ${captureMarks}; node fake-capture.cjs`],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.match(stderr, /the capture record names a different tree \(a stale capture\)/);
    assert.equal((readFileSync(captureMarks, "utf8").match(/x/g) ?? []).length, 1, "the capture ran exactly once — for the judged tree");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "logs", "coverage-capture", `${tree}.json`), "utf8"));
    assert.equal(rec.tree, tree);
  } finally {
    h.cleanup();
  }
});

test("#663 a top-up capture that fails refuses at the suite gate — never a pass, never a silent skip, and the recorded pass survives for the retry", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    plantSuitePass(h, { tip, head: h.rev("main"), tree });
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], captureArgv: ["false"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /capturing coverage first/);
    assert.match(stderr, /no capture, no landing, so the whole-tree pass is not recorded/);
    assert.equal(h.rev("main"), mainBefore, "main was never touched");
    assert.equal(h.rev(BRANCH), tip, "the staging branch keeps the commit");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(rec.tree, tree, "the recorded pass survives the refusal — the retry reuses it and re-attempts the capture");
  } finally {
    h.cleanup();
  }
});

test("#663 a gate that declares no capture step reuses without any top-up — the capture-less reuse stands and the coverage gate refuses it measured-only", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    plantSuitePass(h, { tip, head: h.rev("main"), tree: h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim() });
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], captureArgv: [], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "coverage");
    assert.match(stderr, /reuses the recorded whole-tree pass/);
    assert.doesNotMatch(stderr, /capturing coverage first/, "no capture step declared — nothing to top up, the gate refuses measured-only");
  } finally {
    h.cleanup();
  }
});
