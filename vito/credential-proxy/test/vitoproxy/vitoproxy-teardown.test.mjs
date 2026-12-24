import test from "node:test";
import assert from "node:assert/strict";
import { GONE_POLL_MS, GONE_TIMEOUT_MS, NETWORK_RETRY_MS, NETWORK_RM_ATTEMPTS, TEARDOWN_MAX_WAIT_MS, realSleep, removeContainers, removeNetwork } from "../../src/vitoproxy/vitoproxy-teardown.mjs";
import { stopProxy } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";

const verb = (a) => (a[0] === "network" ? `network ${a[1]}` : a[0]);

function rig({ stillThere = 0, rmReply } = {}) {
  const calls = [];
  const slept = [];
  let polls = 0;
  let rms = 0;
  const docker = (args) => {
    calls.push(args);
    if (verb(args) === "inspect") {
      if (polls++ < stillThere) return "abc\n";
      throw new Error("No such object");
    }
    if (verb(args) === "network inspect") return "ep1 ep2 ";
    if (verb(args) === "network rm") return rmReply ? rmReply(++rms) : "";
    return "";
  };
  return { docker, calls, slept, sleep: (ms) => slept.push(ms), logged: [] };
}

const active = new Error("error while removing network: network vito-net-r1 has active endpoints");
const idx = (calls, v, from = 0) => calls.findIndex((a, i) => i >= from && verb(a) === v);

test("containers are removed and confirmed gone by inspect before any network rm", () => {
  const r = rig({ stillThere: 2 });
  stopProxy({ docker: r.docker, runId: "r1", sleep: r.sleep, log: (l) => r.logged.push(l) });
  assert.ok(idx(r.calls, "rm") < idx(r.calls, "inspect"));
  assert.ok(r.calls.filter((a) => verb(a) === "inspect").length === 3);
  assert.ok(idx(r.calls, "inspect") < idx(r.calls, "network rm"));
  assert.deepEqual(r.slept, [GONE_POLL_MS, GONE_POLL_MS]);
});

test("a first network rm with active endpoints is retried and then succeeds", () => {
  const r = rig({ rmReply: (n) => { if (n === 1) throw active; return ""; } });
  assert.equal(removeNetwork({ docker: r.docker, network: "vito-net-r1", sleep: r.sleep, log: (l) => r.logged.push(l) }), true);
  assert.equal(r.calls.filter((a) => verb(a) === "network rm").length, 2);
  assert.deepEqual(r.slept, [NETWORK_RETRY_MS]);
  assert.deepEqual(r.logged, []);
});

test("endpoints that never release are force-disconnected, then removed once more", () => {
  const r = rig({ rmReply: (n) => { if (n < NETWORK_RM_ATTEMPTS) throw active; return ""; } });
  assert.equal(removeNetwork({ docker: r.docker, network: "vito-net-r1", sleep: r.sleep, log: (l) => r.logged.push(l) }), true);
  const disc = r.calls.filter((a) => verb(a) === "network disconnect");
  assert.deepEqual(disc, [["network", "disconnect", "-f", "vito-net-r1", "ep1"], ["network", "disconnect", "-f", "vito-net-r1", "ep2"]]);
  assert.ok(idx(r.calls, "network disconnect") < r.calls.findLastIndex((a) => verb(a) === "network rm"));
  assert.equal(r.calls.filter((a) => verb(a) === "network rm").length, NETWORK_RM_ATTEMPTS);
});

test("a network that still resists writes its one refusal line to stderr when no log is injected", () => {
  const lines = [];
  let removed;
  process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
  try {
    const r = rig({ rmReply: () => { throw active; } });
    removed = removeNetwork({ docker: r.docker, network: "vito-net-r1", sleep: r.sleep });
  } finally {
    delete process.stderr.write;
  }
  assert.equal(removed, false);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^vito: the network vito-net-r1 was not removed: .*active endpoints/);
});

test("a network that still resists logs exactly one line naming it and the cause, and teardown completes", () => {
  const r = rig({ rmReply: () => { throw active; } });
  stopProxy({ docker: r.docker, runId: "r1", sleep: r.sleep, log: (l) => r.logged.push(l) });
  assert.equal(r.logged.length, 1);
  assert.match(r.logged[0], /vito-net-r1.*active endpoints/);
});

test("a zero timeout asks docker once and reports the container as not confirmed gone, without sleeping", () => {
  const r = rig({ stillThere: Infinity });
  assert.equal(removeContainers({ docker: r.docker, names: ["c"], sleep: r.sleep, timeoutMs: 0 }), false);
  assert.equal(r.calls.filter((a) => verb(a) === "inspect").length, 1);
  assert.deepEqual(r.slept, []);
  assert.equal(removeContainers({ docker: rig({ stillThere: 0 }).docker, names: ["c"], sleep: () => {}, timeoutMs: 0 }), true);
});

test("the wait is bounded by named constants", () => {
  const r = rig({ stillThere: Infinity });
  removeContainers({ docker: r.docker, names: ["c"], sleep: r.sleep });
  assert.equal(r.slept.reduce((a, b) => a + b, 0), GONE_TIMEOUT_MS);
  assert.equal(TEARDOWN_MAX_WAIT_MS, GONE_TIMEOUT_MS + NETWORK_RM_ATTEMPTS * NETWORK_RETRY_MS);
});

test("a budget that is not a whole number of poll intervals ends on the poll past it", () => {
  const r = rig({ stillThere: Infinity });
  assert.equal(removeContainers({ docker: r.docker, names: ["c"], sleep: r.sleep, timeoutMs: 250 }), false);
  assert.equal(r.calls.filter((a) => verb(a) === "inspect").length, 4);
  assert.deepEqual(r.slept, [GONE_POLL_MS, GONE_POLL_MS, GONE_POLL_MS]);
});

test("a container that disappears on the deadline poll is confirmed gone", () => {
  const polls = GONE_TIMEOUT_MS / GONE_POLL_MS;
  const r = rig({ stillThere: polls });
  assert.equal(removeContainers({ docker: r.docker, names: ["c"], sleep: r.sleep }), true);
  assert.equal(r.calls.filter((a) => verb(a) === "inspect").length, polls + 1);
  assert.equal(r.slept.length, polls);
});

test("a budget that is not a number ends the wait after one poll", () => {
  const r = rig({ stillThere: Infinity });
  assert.equal(removeContainers({ docker: r.docker, names: ["c"], sleep: r.sleep, timeoutMs: NaN }), false);
  assert.equal(r.calls.filter((a) => verb(a) === "inspect").length, 1);
  assert.deepEqual(r.slept, []);
});

test("no docker call names a resource outside the run", () => {
  const r = rig({ rmReply: () => { throw active; } });
  stopProxy({ docker: r.docker, runId: "r1", sleep: r.sleep, log: () => {} });
  const named = r.calls.flatMap((a) => a.filter((x) => /^vito-|^ep\d$/.test(x)));
  assert.ok(named.every((x) => x.endsWith("-r1") || /^ep\d$/.test(x)));
});

test("removing a container that is already gone is quiet and not an error", () => {
  const seen = [];
  const docker = (args, opts) => {
    seen.push(opts);
    throw new Error("No such object: vito-proxy-r1");
  };
  removeContainers({ docker, names: ["vito-proxy-r1"], sleep: () => {} });
  assert.ok(seen.length >= 2);
  assert.ok(seen.every((o) => o?.quiet === true));
});

test("a daemon that cannot confirm a removal makes stopProxy say so instead of proceeding silently", () => {
  const logged = [];
  const calls = [];
  const down = new Error("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?");
  const docker = (args) => { calls.push(args); throw down; };
  stopProxy({ docker, runId: "r1", sleep: () => {}, log: (l) => logged.push(l) });
  assert.ok(logged.some((l) => /vito-proxy-r1 was not confirmed removed/.test(l)), logged.join(" | "));
  const inspects = calls.filter((a) => a[0] === "inspect");
  assert.ok(inspects.length <= 2, `the daemon was polled ${inspects.length} times, and a daemon that cannot answer inspect is not worth a hundred polls`);
});

test("a real teardown sleep holds the caller for the whole duration it is asked to wait", () => {
  for (const ms of [0, 60, 150]) {
    const started = process.hrtime.bigint();
    realSleep(ms);
    const waited = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(waited >= ms, `a ${ms} ms teardown sleep returned after ${waited.toFixed(1)} ms, and a real sleep does not end before its clock`);
    assert.ok(waited < ms + 2000, `a ${ms} ms teardown sleep took ${waited.toFixed(1)} ms, far past the ${ms} ms it was asked for`);
  }
});

test("removeContainers polls on a real clock when no sleep is injected", () => {
  const docker = (args) => (args[0] === "inspect" ? "deadbeef\n" : "");
  const started = process.hrtime.bigint();
  const gone = removeContainers({ docker, names: ["vito-proxy-r1"], timeoutMs: 200 });
  const waited = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(gone, false, "a container that answers every inspect is not gone");
  assert.ok(waited >= 150, `removeContainers with no injected sleep returned after ${waited.toFixed(1)} ms, so its default sleep is not a real clock`);
});

test("removeNetwork retries on a real clock when no sleep is injected", () => {
  let rms = 0;
  const docker = (args) => {
    if (args[0] === "network" && args[1] === "rm") {
      rms += 1;
      if (rms === 1) throw new Error("error while removing network: vito-net-r1 has active endpoints");
    }
    return "";
  };
  const started = process.hrtime.bigint();
  const removed = removeNetwork({ docker, network: "vito-net-r1", log: () => {} });
  const waited = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(removed, true);
  assert.equal(rms, 2, "the retry that followed the active-endpoints failure is the one that succeeded");
  assert.ok(waited >= NETWORK_RETRY_MS - 100, `removeNetwork with no injected sleep retried after ${waited.toFixed(1)} ms, so its default sleep is not a real clock`);
});
