import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRunClone, fetchRunBranch } from "../src/handback.mjs";
import { buildStepRunArgs, STEP_SESSION_DIR, HANDBACK_BUNDLE } from "../../back-end/src/runner/runner-args.mjs";
import { initTempRepo } from "./spawn-one-fixture.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const IMAGES = [process.env.VITO_STEP_TEST_IMAGE, "sandcastle:run-pi-in-colima-afk", "sandcastle:run-pi-in-colima"].filter(Boolean);
const docker = (...a) => spawnSync("docker", a, { encoding: "utf8", timeout: 60_000 });
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dockerUp = docker("info").status === 0;
const image = dockerUp ? IMAGES.find((i) => docker("image", "inspect", i).status === 0) : undefined;
if (!dockerUp && process.env.RPI_E2E === "1") throw new Error("docker unavailable (CLI or daemon) — the gate requires this suite's docker tests to RUN (RPI_E2E=1): a did-not-run outcome is a failure, never a skip (#543)");
const absent = !dockerUp ? "skip: docker unavailable (CLI or daemon)" : !image ? `skip: no step image present locally (${IMAGES.join(", ")})` : false;
const declined = (t) => (absent ? (t.diagnostic(absent), true) : false);

const STUBS = {
  exec: 'git -C /work status >/sess/status.log 2>&1\ngit -C /work checkout -q -b vito/r1\necho x >/work/f.txt\ngit -C /work add f.txt\ngit -C /work commit -qm agent-work\nexec sleep 600\n',
  deaf: 'git -C /work status >/sess/status.log 2>&1\ngit -C /work checkout -q -b vito/r1\necho x >/work/f.txt\ngit -C /work add f.txt\ngit -C /work commit -qm agent-work\ntrap "" TERM\nwhile :; do sleep 1; done\n',
};

async function waitFor(fn, what) {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function runStep(stub, end) {
  const scratch = join(ROOT, "tmp");
  mkdirSync(scratch, { recursive: true });
  const base = mkdtempSync(join(scratch, "handback-docker-"));
  const repo = initTempRepo();
  const runId = `hb-${process.pid}-${Date.now()}`;
  const network = `rpi-proxy-hb-${process.pid}`;
  const cleanup = () => {
    docker("rm", "-f", `vito-step-${runId}`);
    docker("network", "rm", network);
    rmSync(base, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  };
  try {
    const clone = join(base, "clone");
    const sess = join(base, "sess");
    mkdirSync(sess);
    await createRunClone({ repoRoot: repo, dest: clone });
    const models = join(base, "models.json");
    writeFileSync(models, "{}");
    const pi = join(base, "pi");
    writeFileSync(pi, `#!/bin/sh\n${stub}`);
    chmodSync(pi, 0o755);
    assert.equal(docker("network", "create", "--internal", network).status, 0, "the per-run network must be creatable");
    const args = buildStepRunArgs({ runId, image, network, cloneDir: clone, sessionDir: sess, modelsJson: models, uid: process.getuid(), gid: process.getgid() });
    const ident = ["GIT_AUTHOR_NAME=a", "GIT_AUTHOR_EMAIL=a@example.invalid", "GIT_COMMITTER_NAME=a", "GIT_COMMITTER_EMAIL=a@example.invalid"].flatMap((e) => ["-e", e]);
    args.splice(1, 0, ...ident, "-v", `${pi}:/usr/local/bin/pi:ro`);
    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const exited = new Promise((r) => child.on("close", r));
    await waitFor(() => existsSync(join(clone, ".git")) && spawnSync("git", ["-C", clone, "rev-parse", "--verify", "-q", "refs/heads/vito/r1"]).status === 0, "the stub's commit in the clone");
    const sha = git(clone, "rev-parse", "refs/heads/vito/r1");
    const ended = end(runId);
    assert.equal(ended.status, 0, `${ended.stderr}`);
    await exited;
    const bundle = existsSync(join(sess, HANDBACK_BUNDLE));
    const fetched = await fetchRunBranch({ clonePath: clone, target: join(base, "host.git"), branch: "vito/r1" });
    const status = existsSync(join(sess, "status.log")) ? readFileSync(join(sess, "status.log"), "utf8") : "";
    return { sha, fetched, bundle, out: out + status, host: join(base, "host.git"), sess };
  } finally {
    cleanup();
  }
}

test("docker stop: the wrapper writes the bundle and the host fetch holds the agent's commit", { timeout: 120_000 }, async (t) => {
  if (declined(t)) return;
  const r = await runStep(STUBS.exec, (id) => docker("stop", "-t", "10", `vito-step-${id}`));
  assert.equal(r.bundle, true, `${STEP_SESSION_DIR}/${HANDBACK_BUNDLE} must exist after SIGTERM`);
  assert.equal(r.fetched, r.sha);
  assert.doesNotMatch(r.out, /dubious ownership/);
});

test("docker kill: no bundle, yet the host fetch holds the agent's commit", { timeout: 120_000 }, async (t) => {
  if (declined(t)) return;
  const r = await runStep(STUBS.exec, (id) => docker("kill", `vito-step-${id}`));
  assert.equal(r.bundle, false, "SIGKILL leaves no bundle");
  assert.equal(r.fetched, r.sha);
  assert.doesNotMatch(r.out, /dubious ownership/);
});

test("a TERM-ignoring agent is KILLed at the stop timeout and the host fetch still holds its commit", { timeout: 120_000 }, async (t) => {
  if (declined(t)) return;
  const r = await runStep(STUBS.deaf, (id) => docker("stop", "-t", "2", `vito-step-${id}`));
  assert.equal(r.bundle, false, "the wrapper waits on the deaf child, so the KILL lands before the bundle");
  assert.equal(r.fetched, r.sha);
});
