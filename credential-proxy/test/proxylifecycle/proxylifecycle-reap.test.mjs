import { test } from "node:test";
import assert from "node:assert/strict";
import { PROXY_LABEL, PROXY_LABEL_STAGE, reapOrphans } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { fakeDocker } from "./proxylifecycle-fixture.mjs";

const MIN_AGE = 3_600_000;
const OLD = Math.floor(Date.now() / 1000) - 7_200;
const RECENT = Math.floor(Date.now() / 1000) - 60;

test("reapOrphans: stage-labelled, non-running, age-passed containers are force-removed", () => {
  const docker = fakeDocker([
    ["ps -a", "abc123|exited\ndef456|running\nghi789|dead\n"],
    ["inspect abc123 --format {{index", String(OLD)],
    ["inspect ghi789 --format {{index", String(RECENT)],
    ["network ls", ""],
  ]);
  const removed = reapOrphans({ docker, minAgeMs: MIN_AGE });
  assert.deepEqual(removed.containers, ["abc123"], "def456 is running and ghi789 is too young — only abc123 is culled");
  assert.deepEqual(docker.calls.find((c) => c[0] === "rm"), ["rm", "-f", "abc123"]);
  const psCall = docker.calls.find((c) => c[0] === "ps");
  const psText = psCall.join(" ");
  assert.ok(psText.includes(`--filter label=${PROXY_LABEL}=${PROXY_LABEL_STAGE}`), "the ps filter is the stage label");
  assert.ok(psText.includes("--format {{.ID}}|{{.State}}"));
  assert.ok(!docker.calls.some((c) => c.join(" ").includes("def456")), "a running container is never inspected, never touched");
  assert.deepEqual(removed.networks, []);
});

test("reapOrphans: empty stage-labelled networks are removed; occupied ones stay", () => {
  const docker = fakeDocker([
    ["ps -a", ""],
    ["network ls", "net-old\nnet-busy\n"],
    ["network inspect net-old --format {{index", String(OLD)],
    ["network inspect net-old --format {{len", "0\n"],
    ["network inspect net-busy --format {{index", String(OLD)],
    ["network inspect net-busy --format {{len", "2\n"],
  ]);
  const removed = reapOrphans({ docker, minAgeMs: MIN_AGE });
  assert.deepEqual(removed.networks, ["net-old"], "net-busy still has members");
  assert.deepEqual(docker.calls.find((c) => c.join(" ") === ["network", "rm", "net-old"].join(" ")), ["network", "rm", "net-old"]);
  const lsCall = docker.calls.find((c) => c[0] === "network" && c[1] === "ls");
  assert.ok(lsCall.join(" ").includes(`--filter label=${PROXY_LABEL}=${PROXY_LABEL_STAGE}`));
});

test("reapOrphans: rm and network-rm failures are best-effort, never fatal", () => {
  const docker = fakeDocker([
    ["ps -a", "aaa|exited\n"],
    ["inspect aaa --format {{index", String(OLD)],
    ["rm", new Error("no such container")],
    ["network ls", "netx\n"],
    ["network inspect netx --format {{index", String(OLD)],
    ["network inspect netx --format {{len", "0\n"],
    ["network rm", new Error("boom")],
  ]);
  const removed = reapOrphans({ docker, minAgeMs: MIN_AGE });
  assert.deepEqual(removed.containers, [], "a failed rm does not report the container as reaped");
  assert.deepEqual(removed.networks, []);
});

test("reapOrphans: inspect failures read as missing labels — nothing is culled", () => {
  const docker = fakeDocker([
    ["ps -a", "xxx|exited\n"],
    ["inspect", new Error("boom")],
    ["network ls", "nety\n"],
    ["network inspect", new Error("boom")],
  ]);
  const removed = reapOrphans({ docker, minAgeMs: MIN_AGE });
  assert.deepEqual(removed.containers, [], "an unreadable start label blocks the reap");
  assert.deepEqual(removed.networks, []);
});
