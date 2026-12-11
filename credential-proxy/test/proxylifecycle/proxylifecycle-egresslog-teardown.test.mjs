import { test } from "node:test";
import assert from "node:assert/strict";
import { EGRESS_NAME_PREFIX, removeEgressSidecar, startEgressSidecar } from "../../src/proxylifecycle/proxylifecycle-egresslog.mjs";
import { fakeDocker, tempDir } from "./proxylifecycle-fixture.mjs";

const NAME = `${EGRESS_NAME_PREFIX}cafe1234`;
const NETWORK = "rpi-proxy-cafe1234";
const REFUSED = "cannot remove running container";

function sidecarDocker(rmFailures = 0, killFails = false) {
  const calls = [];
  const started = fakeDocker([
    ["{{.State.Running}}", "true\n"],
    ["Networks", `${NETWORK} bridge\n`],
  ]);
  const fn = (args) => {
    calls.push(args);
    if (args[0] === "rm" && rmFailures > 0) {
      rmFailures--;
      throw new Error(REFUSED);
    }
    if (args[0] === "kill" && killFails) throw new Error("kill boom");
    return started(args);
  };
  fn.calls = calls;
  return fn;
}

const rmCalls = (docker) => docker.calls.filter((c) => c[0] === "rm");

function captureStderr() {
  const chunks = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (s) => (chunks.push(String(s)), true);
  return { restore: () => (process.stderr.write = orig), text: () => chunks.join("") };
}

test("#1797 removeEgressSidecar: a forced remove that lands is one docker call and says nothing", () => {
  const docker = sidecarDocker();
  const said = [];
  removeEgressSidecar(docker, NAME, (line) => said.push(line));
  assert.deepEqual(docker.calls, [["rm", "-f", NAME]], "a removal that lands makes no extra docker call behind it");
  assert.deepEqual(said, [], "a removal that lands is not alarming enough to print");
});

test("#1797 removeEgressSidecar: a refused forced remove escalates to kill then remove, in that order, and still says nothing", () => {
  const docker = sidecarDocker(1);
  const said = [];
  removeEgressSidecar(docker, NAME, (line) => said.push(line));
  assert.deepEqual(docker.calls, [["rm", "-f", NAME], ["kill", NAME], ["rm", "-f", NAME]], "the escalation the runner records is remove, kill, remove");
  assert.deepEqual(said, [], "a removal that landed on the escalation is not alarming enough to print either");
});

test("#1797 removeEgressSidecar: a sidecar that will not go away names the container and the command to run on the host", () => {
  const docker = sidecarDocker(2);
  const said = [];
  removeEgressSidecar(docker, NAME, (line) => said.push(line));
  const text = said.join("");
  assert.equal(said.length, 1, `the operator hears once, got ${JSON.stringify(said)}`);
  assert.ok(text.includes(NAME), `the message names the container left behind, got ${text}`);
  assert.ok(text.includes(`docker rm -f ${NAME}`), `the message prints the exact command to run, got ${text}`);
  assert.ok(text.includes("Colima VM"), `the message names where the docker calls run, got ${text}`);
  assert.ok(!text.includes("reaper"), `the message does not promise a reaper that skips running containers, got ${text}`);
});

test("#1797 removeEgressSidecar: a kill the daemon also refuses is named rather than dropped", () => {
  const docker = sidecarDocker(2, true);
  const said = [];
  removeEgressSidecar(docker, NAME, (line) => said.push(line));
  const text = said.join("");
  assert.deepEqual(docker.calls, [["rm", "-f", NAME], ["kill", NAME], ["rm", "-f", NAME]], "a refused kill does not stop the second removal from being attempted");
  assert.ok(text.includes("kill boom") && text.includes(REFUSED), `the report carries what each step said, got ${text}`);
});

test("#1797 the sidecar teardown escalates and speaks through stderr when the forced remove is refused", async () => {
  const docker = sidecarDocker(2);
  const err = captureStderr();
  try {
    const sidecar = await startEgressSidecar(docker, {
      network: NETWORK, runId: "cafe1234", started: "1", image: "node:22", logDir: tempDir("egress-teardown-"),
    });
    await sidecar.teardown();
  } finally {
    err.restore();
  }
  const text = err.text();
  assert.equal(text.split("\n").filter(Boolean).length, 1, `the refused teardown speaks exactly one line, got ${JSON.stringify(text)}`);
  assert.ok(text.includes(NAME) && text.includes(`docker rm -f ${NAME}`), `the teardown names the container and prints the command, got ${text}`);
  assert.ok(!text.includes("reaper"), `the teardown does not promise the reaper, got ${text}`);
  assert.deepEqual(rmCalls(docker).map((c) => c.join(" ")), [`rm -f ${NAME}`, `rm -f ${NAME}`], "the teardown retried the removal once");
  assert.ok(docker.calls.some((c) => c.join(" ") === `kill ${NAME}`), "the retry escalated through a kill the recorded calls show");
});
