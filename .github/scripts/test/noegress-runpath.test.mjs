import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { denyPlan, loadAllowlist, runPathSteps, runRunpath } from "../egress-deny.mjs";
import { defaultRunpathGate, runRunpathGate } from "../../../afk-run/src/afksync/afksync-runpath.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");
const sink = () => ({ text: "", write(s) { this.text += s; } });
const NONE = { mode: "none", probe: { unshare: "denied", docker: "absent", image: null } };

test("#894 the allowlist is data and every endpoint and exception carries a real reason", () => {
  const allow = loadAllowlist();
  assert.deepEqual(allow.endpoints.map((e) => e.id), ["model-api", "gh-queue", "git-remote"], "the runtime endpoints are exactly the three named; growing the list is a deliberate edit of this pin with a reason");
  for (const e of allow.endpoints) {
    assert.ok(["loopback", "outside-probe"].includes(e.reach), `${e.id}: reach`);
    assert.ok(e.via.length >= 20 && e.reason.length >= 40, `${e.id}: via and reason are data and must say why`);
  }
  assert.deepEqual(allow.exceptions, [], "no step is skipped under the deny: the image carries the dependencies");
  for (const e of allow.exceptions) assert.ok(e.reason.length >= 40 && e.removedBy.length >= 20, `${e.id}: a named exception carries its reason and its remover`);
});

test("#894 the probed steps are the launch preflight and the sandbox setup, with no skipped step", () => {
  const steps = runPathSteps(loadAllowlist());
  assert.deepEqual(steps.map((s) => s.id), ["preflight", "sandbox-setup"]);
  assert.deepEqual(steps[0].argv, ["bash", "bin/afk.sh", "--preflight"]);
  assert.ok(steps[1].argv.includes("--deps-dir"), "the staged dependency dir reaches the setup as an argument, which survives the container env allowlist");
  assert.ok(!steps[1].argv.some((a) => a.startsWith("--probe-skip")));
});

test("#894 with no deny rung the probe skips loudly locally and refuses under --strict", () => {
  const lenient = sink();
  assert.equal(runRunpath({ root: ROOT, plan: NONE, out: lenient }), 3);
  assert.match(lenient.text, /^SKIP runpath — no kernel deny rung/);
  const strict = sink();
  assert.equal(runRunpath({ root: ROOT, plan: NONE, strict: true, out: strict }), 4);
  assert.match(strict.text, /^FAIL runpath — no kernel deny rung/);
  assert.match(strict.text, /\nrunpath: no deny rung in this environment \(needs unshare or docker\); the landing gate on the host runs it\n$/);
  assert.match(lenient.text, /no deny rung in this environment .*the landing gate on the host runs it/);
  assert.equal(runRunpath({ root: ROOT, plan: { mode: "optout", probe: {} }, strict: true, out: sink() }), 4);
});

test("#894 a step that fails under the deny fails the probe and names the step", () => {
  const out = sink();
  const spawnSync = (cmd, args) => (args.some((a) => a.endsWith("sandbox-setup.sh")) ? { status: 1, stderr: "curl: could not resolve host" } : { status: 0, stderr: "" });
  const rc = runRunpath({ root: ROOT, plan: { mode: "marker", mechanism: "test", probe: {} }, out, deps: { spawnSync, hasTool: () => true } });
  assert.equal(rc, 1);
  assert.match(out.text, /ok preflight/);
  assert.match(out.text, /FAIL runpath: sandbox-setup did not succeed with the network cut/);
  assert.match(out.text, /could not resolve host/);
});

test("#894 a green run reports each step", () => {
  const out = sink();
  const rc = runRunpath({ root: ROOT, plan: { mode: "marker", mechanism: "test", probe: {} }, out, deps: { spawnSync: () => ({ status: 0 }), hasTool: () => true } });
  assert.equal(rc, 0);
  assert.match(out.text, /ok sandbox-setup under marker/);
});

test("#894 the landing gate refuses on a probe exit, a missing verdict and a missing probe — never a skip", async () => {
  const mk = (src) => ({ argv: ["node", "-e", src], timeoutSecs: 20, overridden: true });
  const refusedOut = sink();
  const refused = await runRunpathGate({ root: ROOT, gate: mk("process.exit(4)"), out: refusedOut });
  assert.equal(refusedOut.text, "", "a refusal writes no pass line");
  assert.equal(refused.kind, "capability");
  assert.match(refused.detail, /the probe exited 4/);
  const passOut = sink();
  assert.equal(await runRunpathGate({ root: ROOT, gate: mk("0"), out: passOut }), null);
  assert.match(passOut.text, /^AFK gate: runpath passed overridden \(\d+s\)\n$/);
  const bare = mkdtempSync(join(tmpdir(), "runpath-"));
  try {
    const gone = await runRunpathGate({ root: bare, gate: defaultRunpathGate() });
    assert.match(gone.detail, /does not exist/);
    mkdirSync(join(bare, ".github/scripts"), { recursive: true });
    writeFileSync(join(bare, ".github/scripts/egress-deny.mjs"), "process.exit(0)\n");
    const noVerdict = await runRunpathGate({ root: bare, gate: defaultRunpathGate() });
    assert.match(noVerdict.detail, /without a sandbox-setup verdict/);
    const lines = async (body) => {
      writeFileSync(join(bare, ".github/scripts/egress-deny.mjs"), body);
      const o = sink();
      assert.equal(await runRunpathGate({ root: bare, gate: defaultRunpathGate(), out: o }), null);
      return o.text;
    };
    assert.match(await lines('console.log("egress deny: docker rung — x\\nok sandbox-setup")\n'), /^AFK gate: runpath passed under docker rung \(\d+s\)\n$/);
    assert.match(await lines('console.log("ok sandbox-setup")\n'), /^AFK gate: runpath passed under rung unknown \(\d+s\)\n$/);
  } finally {
    rmSync(bare, { recursive: true, force: true });
  }
});

const rung = ["unshare", "docker"].includes(denyPlan().mode);

test("#894 on a real deny rung the tree passes and an injected downloader in the setup fails; without one the probe refuses strictly", () => {
  if (!rung) {
    assert.equal(runRunpath({ root: ROOT, plan: NONE, strict: true, out: sink() }), 4);
    return;
  }
  const ok = runRunpath({ root: ROOT, out: sink() });
  assert.equal(ok, 0);
  const fix = mkdtempSync(join(tmpdir(), "runpath-fix-"));
  try {
    mkdirSync(join(fix, "bin"), { recursive: true });
    mkdirSync(join(fix, "afk-run/src"), { recursive: true });
    writeFileSync(join(fix, "bin/afk.sh"), "exit 0\n");
    writeFileSync(join(fix, "afk-run/src/sandbox-setup.sh"), "exec 3<>/dev/tcp/192.0.2.1/80\n");
    const out = sink();
    assert.equal(runRunpath({ root: fix, out }), 1);
    assert.match(out.text, /sandbox-setup did not succeed/);
  } finally {
    rmSync(fix, { recursive: true, force: true });
  }
});

test("#894 a host without the docker CLI skips the launch preflight loudly and still runs the setup", () => {
  const out = sink();
  const ran = [];
  const spawnSync = (cmd, args) => { ran.push(args); return { status: 0 }; };
  const rc = runRunpath({ root: ROOT, plan: { mode: "marker", mechanism: "test", probe: {} }, out, deps: { spawnSync, hasTool: () => false } });
  assert.equal(rc, 0);
  assert.match(out.text, /skip preflight: docker CLI absent/);
  assert.equal(ran.length, 1);
});

test("#940 a rung that exists keeps the failing-step output without the no-rung message", () => {
  const out = sink();
  const spawnSync = () => ({ status: 1, stderr: "boom" });
  assert.equal(runRunpath({ root: ROOT, plan: { mode: "marker", mechanism: "test", probe: {} }, out, deps: { spawnSync, hasTool: () => true } }), 1);
  assert.match(out.text, /FAIL runpath: preflight did not succeed with the network cut/);
  assert.doesNotMatch(out.text, /no deny rung/);
});
