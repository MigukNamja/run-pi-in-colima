import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROXY_LABEL, PROXY_LABEL_STAGE, PROXY_LABEL_START, REAP_MIN_AGE_MS, reapOrphans, startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { proxylifecycleFakeDocker } from "./proxylifecycle-fixture.mjs";
import { fakeDockerFor, lifeFixture } from "./proxylifecycle-lifecycle-cases.mjs";
import { REAP_MIN_AGE_MS as VITO_MIN_AGE, reapStale, startProxy } from "../../../vito/credential-proxy/src/vitoproxy/vitoproxy-lifecycle.mjs";
import { parseGrants } from "../../../vito/credential-proxy/src/vitoproxy/vitoproxy-policy.mjs";
import { PROXY_LABEL_START as VITO_LABEL_START } from "../../../vito/credential-proxy/src/vitoproxy/vitoproxy-shared.mjs";
import { PUBLISH_LABEL_START, PUBLISH_MIN_AGE_MS } from "../../../vito/cezar-launch/src/cezarlaunch/cezarlaunch-shared.mjs";
import { publishArgs } from "../../../vito/cezar-launch/src/cezarlaunch/cezarlaunch-args.mjs";

const STAMP_NOW = Date.now();
const MIN_AGE = 3_600_000;
const MINUTE = 60_000;
const OLD = Math.floor(STAMP_NOW / 1000) - 7_200;
const RECENT = Math.floor(STAMP_NOW / 1000) - 60;
const VITO_GRANTS = parseGrants([{ name: "T", value: "sekret-value", hosts: ["h.test"], header: "x-t" }]);

function stampedLabel(text, key) {
  const token = text.split(" ").find((part) => part.startsWith(`${key}=`));
  assert.ok(token !== undefined, `the writer stamped the ${key} label`);
  return token.slice(key.length + 1);
}

function readHostStamp(fixture, docker) {
  const calls = docker.calls.map((c) => c.join(" ")).join(" ");
  assert(calls.length > 0, `the host writer was handed a docker stub for ${JSON.stringify(fixture.storeDir)} that recorded no call, so its start stamp would read off an empty log`);
  return stampedLabel(calls, PROXY_LABEL_START);
}

function vitoproxyStamp(now) {
  const logDir = mkdtempSync(join(tmpdir(), "pl-reap-log-"));
  try {
    const calls = [];
    startProxy({ runId: "r1", image: "vito-proxy:dev", command: ["node", "/app/server.mjs"], caDir: "/tmp/ca", logDir, grants: VITO_GRANTS, now, docker: (args) => calls.push(args) });
    return stampedLabel(calls.map((c) => c.join(" ")).join(" "), VITO_LABEL_START);
  } finally {
    rmSync(logDir, { recursive: true, force: true });
  }
}

function publishStamp() {
  const args = publishArgs({ name: "vito-cezar-pub-r1", tag: "vito-launch:dev", network: "vito-pub-r1", target: "vito-cezar-r1", runId: "r1" });
  return stampedLabel(args.join(" "), PUBLISH_LABEL_START);
}

const reaperRig = (stamp) => proxylifecycleFakeDocker([
  ["{{len", "0\n"],
  ["{{index", `${stamp}\n`],
  ["ps -a", "old|exited\n"],
  ["network ls", "net-old\n"],
]);

function everyStamp(fixture, docker, now) {
  return [readHostStamp(fixture, docker), vitoproxyStamp(now - MINUTE), publishStamp()];
}

async function withWriterFixture(run) {
  const fixture = lifeFixture();
  try {
    return await run(fixture, fakeDockerFor(fixture.cfgText));
  } finally {
    fixture.dispose();
  }
}

test("every writer stamps the start label in the one unit the reapers read", async () => {
  const ceiling = Math.floor(STAMP_NOW / 1000) + 60;
  await withWriterFixture(async (fixture, docker) => {
    await startProxyLifecycle({ storeDir: fixture.storeDir, docker, noSignalHandlers: true });
    for (const stamp of everyStamp(fixture, docker, STAMP_NOW)) {
      assert.match(stamp, /^\d+$/, `the ${stamp} start stamp is decimal`);
      assert.ok(Number(stamp) <= ceiling, `the ${stamp} start stamp is unix seconds, not a wider unit that reads as the distant past`);
    }
  });
});

test("every reaper spares a container a writer just stamped a minute ago", async () => {
  await withWriterFixture(async (fixture, docker) => {
    await startProxyLifecycle({ storeDir: fixture.storeDir, docker, noSignalHandlers: true });
    for (const stamp of everyStamp(fixture, docker, STAMP_NOW)) {
      const host = reaperRig(stamp);
      assert.deepEqual(reapOrphans({ docker: host, minAgeMs: REAP_MIN_AGE_MS }), { containers: [], networks: [], failed: { containers: [], networks: [] } }, `the host reaper spares the ${stamp} stamp`);
      assert.deepEqual(reapStale({ docker: reaperRig(stamp), now: STAMP_NOW, minAgeMs: VITO_MIN_AGE }), [], `the vitoproxy reaper spares the ${stamp} stamp`);
    }
  });
});

test("the three reapers agree on one minimum age", () => {
  assert.deepEqual([VITO_MIN_AGE, PUBLISH_MIN_AGE_MS], [REAP_MIN_AGE_MS, REAP_MIN_AGE_MS], "the other two reapers wait the host reaper's 15 minutes");
});

test("reapOrphans: stage-labelled, non-running, age-passed containers are force-removed", () => {
  const docker = proxylifecycleFakeDocker([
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
  const docker = proxylifecycleFakeDocker([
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

test("reapOrphans: rm and network-rm failures are best-effort, never fatal, and are named in the report", () => {
  const docker = proxylifecycleFakeDocker([
    ["ps -a", "aaa|exited\n"],
    ["inspect aaa --format {{index", String(OLD)],
    ["rm -f aaa", new Error("no such container")],
    ["network ls", "netx\n"],
    ["network inspect netx --format {{index", String(OLD)],
    ["network inspect netx --format {{len", "0\n"],
    ["network rm", new Error("boom")],
  ]);
  const removed = reapOrphans({ docker, minAgeMs: MIN_AGE });
  assert.deepEqual(removed.containers, [], "a failed rm does not report the container as reaped");
  assert.deepEqual(removed.networks, []);
  assert.deepEqual(removed.failed, { containers: ["aaa"], networks: ["netx"] }, "the report tells a failed reap apart from an empty one by naming what it could not remove");
});

test("reapOrphans: inspect failures read as missing labels — nothing is culled", () => {
  const docker = proxylifecycleFakeDocker([
    ["ps -a", "xxx|exited\n"],
    ["inspect", new Error("boom")],
    ["network ls", "nety\n"],
    ["network inspect", new Error("boom")],
  ]);
  const removed = reapOrphans({ docker, minAgeMs: MIN_AGE });
  assert.deepEqual(removed.containers, [], "an unreadable start label blocks the reap");
  assert.deepEqual(removed.networks, []);
});
