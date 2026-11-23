import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WARM_COMMAND,
  cacheMissRefusal,
  depsStepRefusal,
  gateStepRefusal,
  installMergedDeps,
  keepDomainLogs,
  keepGateLog,
} from "../../src/afksync/afksync-mergedtree.mjs";

function rig() {
  const base = mkdtempSync(join(tmpdir(), "mtlogs-"));
  const root = join(base, "root");
  const wt = join(base, "wt");
  mkdirSync(root);
  mkdirSync(wt);
  const logPath = join(base, "20260101.log");
  writeFileSync(logPath, "ok 1 - a\nnot ok 2 - broken thing\n");
  return { base, root, wt, logPath };
}

const refusal = () => ({ kind: "suite", repair: "base repair", mergeErr: "", detail: "d" });

test("keepGateLog passes a missing refusal through unchanged", () => {
  const { root, wt, logPath } = rig();
  assert.equal(keepGateLog({ root, wt, logPath, refusal: null }), null);
  assert.equal(keepGateLog({ root, wt, logPath, refusal: undefined }), undefined);
  assert.equal(existsSync(join(root, ".sandcastle")), false);
});

test("keepGateLog keeps the log and lists the reds", () => {
  const { root, wt, logPath } = rig();
  const out = keepGateLog({ root, wt, logPath, refusal: refusal() });
  assert.match(out.repair, /kept at \.sandcastle\/logs\/gate-20260101\.log/);
  assert.deepEqual(out.reds, ["broken thing"]);
  assert.equal(readFileSync(join(root, ".sandcastle", "logs", "gate-20260101.log"), "utf8"), readFileSync(logPath, "utf8"));
});

test("keepGateLog returns the refusal untouched when the log is unreadable", () => {
  const { root, wt, base } = rig();
  const out = keepGateLog({ root, wt, logPath: join(base, "gone.log"), refusal: refusal() });
  assert.equal(out.repair, "base repair");
  assert.equal(out.reds, undefined);
});

test("keepGateLog points at a durable verify log directory", () => {
  const { root, wt, logPath, base } = rig();
  mkdirSync(join(base, "vdir"));
  const verifyLog = join(base, "vdir", "merged.tap");
  writeFileSync(verifyLog, "tap");
  const out = keepGateLog({ root, wt, logPath, refusal: refusal(), verifyLog });
  assert.match(out.repair, /under \.sandcastle\/logs\/vdir\//);
  assert.match(out.repair, /merged\.tap there/);
  assert.doesNotMatch(out.repair, /domain suite's own TAP log/);
});

test("keepGateLog keeps the worktree's domain logs when no verify log exists", () => {
  const { root, wt, logPath } = rig();
  mkdirSync(join(wt, ".sandcastle", "logs"), { recursive: true });
  writeFileSync(join(wt, ".sandcastle", "logs", "dom.log"), "x");
  const out = keepGateLog({ root, wt, logPath, refusal: refusal() });
  assert.match(out.repair, /gate-20260101\.domains\//);
  assert.ok(existsSync(join(root, ".sandcastle", "logs", "gate-20260101.domains", "dom.log")));
});

test("keepDomainLogs copies only .log files and returns the directory name", () => {
  const { root, wt } = rig();
  const from = join(wt, ".sandcastle", "logs");
  mkdirSync(from, { recursive: true });
  writeFileSync(join(from, "a.log"), "a");
  writeFileSync(join(from, "b.txt"), "b");
  assert.equal(keepDomainLogs({ root, wt, stamp: "s1" }), "gate-s1.domains");
  assert.deepEqual(readdirSync(join(root, ".sandcastle", "logs", "gate-s1.domains")), ["a.log"]);
});

test("keepDomainLogs returns null for a missing, empty or uncopyable log dir", () => {
  const { root, wt } = rig();
  assert.equal(keepDomainLogs({ root, wt, stamp: "s" }), null);
  mkdirSync(join(wt, ".sandcastle", "logs"), { recursive: true });
  assert.equal(keepDomainLogs({ root, wt, stamp: "s" }), null);
  writeFileSync(join(wt, ".sandcastle", "logs", "a.log"), "a");
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  writeFileSync(join(root, ".sandcastle", "logs"), "a file, not a dir");
  assert.equal(keepDomainLogs({ root, wt, stamp: "s" }), null);
});

test("gateStepRefusal is a suite refusal carrying the log tail", () => {
  const { logPath } = rig();
  const r = gateStepRefusal({ repair: "rep", logPath, detail: "det" });
  assert.deepEqual(r, { kind: "suite", repair: "rep", mergeErr: "ok 1 - a\nnot ok 2 - broken thing", detail: "det" });
  assert.equal(gateStepRefusal({ repair: "r", logPath: null, detail: "d" }).mergeErr, "(no captured output)");
});

test("depsStepRefusal names the deps step, the timeout and the error", () => {
  const { logPath } = rig();
  const r = depsStepRefusal({ r: { timedOut: true, error: "boom" }, gate: { timeoutSecs: 7 }, logPath, full: "" });
  assert.equal(r.kind, "suite");
  assert.match(r.repair, /--only deps --strict/);
  assert.match(r.repair, /hard 7s bound/);
  assert.match(r.repair, /fail closed/);
  assert.equal(r.detail, "whole-tree gate dependency install failed: boom");
  const quiet = depsStepRefusal({ r: {}, gate: { timeoutSecs: 7 }, logPath, full: "" });
  assert.doesNotMatch(quiet.repair, /hard 7s/);
  assert.equal(quiet.detail, "whole-tree gate dependency install failed:");
});

test("depsStepRefusal turns a host tool gap into a capability refusal", () => {
  const { logPath } = rig();
  const full = "FAIL deps — the step cannot run here: install jq\n";
  const r = depsStepRefusal({ r: {}, gate: { timeoutSecs: 7 }, logPath, full });
  assert.equal(r.kind, "capability");
  assert.match(r.detail, /install jq/);
});

test("cacheMissRefusal names the cache path and the warm command", () => {
  const r = cacheMissRefusal({ cache: "/c/key" });
  assert.equal(r.kind, "suite");
  assert.match(r.repair, /\(\/c\/key\)/);
  assert.ok(r.repair.includes(WARM_COMMAND));
  assert.equal(r.detail, "whole-tree gate dependency cache miss: /c/key");
  assert.equal(r.mergeErr, "(no captured output)");
});

test("installMergedDeps refuses with the cache miss when the cache is cold", async () => {
  const { root, wt, logPath } = rig();
  writeFileSync(join(wt, "package-lock.json"), "{}");
  const r = await installMergedDeps({ wt, gate: { timeoutSecs: 5, cacheDeps: true }, logPath, root });
  assert.equal(r.kind, "suite");
  assert.match(r.detail, /cache miss/);
});
