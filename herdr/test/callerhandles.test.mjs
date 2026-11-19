import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startHerdrBroker, buildResumeArgv, sessionPaths, resumeArgvRejection, RESUME_HINT } from "../src/herdr-broker/herdr-broker.mjs";
import { startHerdrLadder, BROKER_SOURCE, FALLBACK_SOURCE } from "../src/herdr/herdr-ladder.mjs";
import { runQueue } from "../../afk-run/src/afkqueue.mjs";
import { endOfRunSync } from "../../afk-run/src/afksync.mjs"; process.env.AFK_RUNPATH_GATE_ARGV ??= JSON.stringify(["true"]);
import { planEnv } from "../../credential-proxy/src/forwards.mjs";
import { ProxyConfigError } from "../../credential-proxy/src/proxylifecycle/proxylifecycle.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

const keysOf = (value) => Object.keys(value).sort();

const collector = () => {
  const chunks = [];
  return { stream: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
};

test("#421 startHerdrBroker: the decline resolves undefined — the caller's no-container branch, never a throw and never a partial handle", async () => {
  const logs = [];
  assert.equal(await startHerdrBroker({ socketPath: "", paneId: "pane-x", log: (l) => logs.push(l) }), undefined);
  assert.equal(await startHerdrBroker({ socketPath: join(tmpdir(), "callerhandles-absent.sock"), paneId: "", log: (l) => logs.push(l) }), undefined);
  assert.equal(await startHerdrBroker(), undefined);
  assert.ok(logs.filter((l) => l.includes("FAIL CLOSED")).length >= 2, "each declined start is loud, not silent");
});

test("#421 startHerdrBroker: the resolved handle carries exactly the eight keys tui.mts forwards and the ladder consumes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "callerhandles-broker-"));
  try {
    const broker = await startHerdrBroker({
      socketPath: join(dir, "absent-upstream.sock"),
      paneId: "pane-x",
      log: () => {},
    });
    assert.ok(broker, "the promise resolves only once the listener is up — callers await it before the container exists");
    assert.deepEqual(keysOf(broker), ["addr", "isListening", "pause", "port", "rebind", "resume", "stop", "token"]);
    assert.equal(typeof broker.port, "number");
    assert.ok(broker.port > 0, "the bind is ephemeral");
    assert.equal(broker.addr, `192.168.5.2:${broker.port}`, "addr = <dialHost>:<port> — HERDR_BROKER_ADDR's exact value");
    assert.match(broker.token, /^[0-9a-f]{64}$/, "the token is 32 random bytes, hex — HERDR_BROKER_TOKEN's exact shape");
    for (const name of ["pause", "resume", "rebind", "stop"]) {
      assert.equal(typeof broker[name], "function", `${name} is a function on the live handle, not a snapshot value`);
    }
    assert.equal(broker.isListening(), true, "isListening reads live state — true at resolve");
    broker.stop();
    assert.equal(broker.isListening(), false, "stop tears the listener down and the handle reads it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function ladderHarness(extra = {}) {
  const events = [];
  const opts = {
    paneId: "pane-ladder",
    socketPath: "",
    working: () => false,
    run: (args) => {
      events.push(args.join(" "));
      return "";
    },
    log: () => {},
    pollMs: 3_600_000,
    stabilizeMs: 3_600_000,
    ...extra,
  };
  return { events, opts };
}

const isRelease = (event, src) => event.startsWith("pane release-agent") && event.includes(`--source ${src} `);
const isReport = (event, src) => event.startsWith("pane report-agent") && event.includes(`--source ${src} `);

test("#421 startHerdrLadder: the handle is exactly three live functions — tier reads, engageFallback mutates (a trigger, never a reporter), stop releases both sources", () => {
  const { events, opts } = ladderHarness({
    broker: {
      pause() {
        events.push("pause");
      },
      resume() {
        events.push("resume");
      },
      isListening() {
        return true;
      },
      async rebind() {
        return true;
      },
    },
  });
  const handle = startHerdrLadder(opts);
  try {
    assert.deepEqual(keysOf(handle), ["engageFallback", "stop", "tier"]);
    for (const name of ["engageFallback", "stop", "tier"]) {
      assert.equal(typeof handle[name], "function", `${name} is a function on the live handle`);
    }
    assert.equal(handle.tier(), "broker", "tier() is the zero-arg state reader");
    const before = handle.tier();
    assert.equal(handle.engageFallback(), undefined, "the engage trigger returns nothing — its effect is the tier mutation, never a reported value");
    assert.equal(handle.tier(), "fallback");
    assert.notEqual(before, handle.tier());
    assert.equal(events[0], "pause", "the quiescent handover begins with the broker paused");
    const releaseBroker = events.findIndex((e) => isRelease(e, BROKER_SOURCE));
    const reportFallback = events.findIndex((e) => isReport(e, FALLBACK_SOURCE));
    assert.ok(releaseBroker > -1 && releaseBroker < reportFallback, "the broker source is released before the first fallback report");
    const eventsBeforeRefire = events.length;
    handle.engageFallback("channel-marker");
    assert.equal(handle.tier(), "fallback", "re-firing the one-way door is a no-op");
    assert.equal(events.length, eventsBeforeRefire, "a no-op engage sends nothing");
  } finally {
    handle.stop();
  }
  assert.ok(events.some((e) => isRelease(e, BROKER_SOURCE)), "stop releases the broker source");
  assert.ok(events.some((e) => isRelease(e, FALLBACK_SOURCE)), "stop releases the fallback source (rows are sticky; per-pane agent slot)");
  assert.equal(handle.tier(), "fallback", "tier() stays readable after stop");
});

test("#421 startHerdrLadder: no broker — the fallback tier runs from t0 and engageFallback without a broker is a no-op", () => {
  const { events, opts } = ladderHarness();
  const handle = startHerdrLadder(opts);
  try {
    assert.equal(handle.tier(), "fallback", "tier() reads fallback immediately, before any poll");
    assert.ok(events.some((e) => isReport(e, FALLBACK_SOURCE)), "the construction-time state report goes out under the fallback source");
    handle.engageFallback();
    assert.equal(handle.tier(), "fallback", "engage without a broker cannot change the tier");
  } finally {
    handle.stop();
  }
});

test("#421 sessionPaths: the success shape is exactly {ok, hostPath, containerPath} — the dual-path mapping a caller destructures", () => {
  const m = sessionPaths({ hostSessionsDir: "/Users/mac/proj/.sandcastle/pi-sessions", sessionId: "abc123.jsonl" });
  assert.deepEqual(keysOf(m), ["containerPath", "hostPath", "ok"]);
  assert.equal(m.ok, true);
  assert.equal(m.hostPath, "/Users/mac/proj/.sandcastle/pi-sessions/abc123.jsonl", "hostPath = <hostSessionsDir>/<id> (staleness checks run host-side)");
  assert.equal(m.containerPath, "/home/agent/workspace/.sandcastle/pi-sessions/abc123.jsonl", "containerPath = <containerSessionDir>/<id> (the argv's --session)");
});

test("#421 sessionPaths: refusal is exactly {ok:false, reason} — a shape distinct from the success shape, never a throw", () => {
  const host = "/Users/mac/proj/.sandcastle/pi-sessions";
  for (const bad of [{ sessionId: "../escape.jsonl" }, { sessionId: "notes.txt" }, { hostSessionsDir: "/tmp/elsewhere", sessionId: "a.jsonl" }, {}]) {
    const m = sessionPaths({ hostSessionsDir: host, ...bad });
    assert.deepEqual(keysOf(m), ["ok", "reason"], `refusal shape for ${JSON.stringify(bad)}`);
    assert.equal(m.ok, false);
    assert.equal(typeof m.reason, "string");
    assert.ok(m.reason.length > 0, "the refusal names its reason");
  }
});

test("#421 buildResumeArgv: success is exactly {ok, argv, bytes} and the argv is the spec's three-element sh -c wrapper — never a docker argv", () => {
  const id = "a".repeat(64);
  const path = "/home/agent/workspace/.sandcastle/pi-sessions/abc123.jsonl";
  const m = buildResumeArgv({ containerId: id, containerPath: path, term: "xterm-256color", colorterm: "truecolor" });
  assert.deepEqual(keysOf(m), ["argv", "bytes", "ok"]);
  assert.equal(m.ok, true);
  assert.equal(m.argv.length, 3, "the spec'd sh -c wrapper: one command element, one script element");
  assert.equal(m.argv[0], "sh");
  assert.equal(m.argv[1], "-c");
  const script = m.argv[2];
  assert.ok(script.includes(`docker start ${id}`), "the script starts the stopped container first");
  assert.ok(
    script.includes(`docker exec -it -e TERM=xterm-256color -e COLORTERM=truecolor ${id} pi --session ${path}`),
    "the exec carries the sane TERM/COLORTERM values as -e flags and the in-container session path",
  );
  assert.ok(script.includes(`|| echo "${RESUME_HINT}"`), "the failure path echoes the bin/tui.sh remedy");
  assert.equal(m.bytes, script.length, "bytes is the script's length — the binding budget, the script rides as one element");
  assert.equal(resumeArgvRejection(m.argv), null, "the builder's own output passes the broker's admissibility validator");
});

test("#421 buildResumeArgv: refusal is exactly {ok:false, reason} — never a throw, never a partial argv", () => {
  for (const bad of [{ containerId: "docker" }, { containerId: "a".repeat(64), containerPath: "relative/path" }, { containerId: "a".repeat(64), containerPath: "/ok/'path'" }, {}]) {
    const m = buildResumeArgv(bad);
    assert.deepEqual(keysOf(m), ["ok", "reason"], `refusal shape for ${JSON.stringify(bad)}`);
    assert.equal(m.ok, false);
    assert.ok(m.reason.length > 0, "the refusal names its reason");
  }
});

function queueFixture() {
  const dir = mkdtempSync(join(tmpdir(), "callerhandles-queue-"));
  const git = (args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  copyFileSync(join(ROOT, "bin", "lib", "afksync.sh"), join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(join(ROOT, "afk-run", "test", "fake-capture.cjs"), join(dir, "fake-capture.cjs"));
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\n");
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return { dir, git };
}

test("#421 runQueue: the resolved value is exactly {exitCode, summary, stopReason} and the summary line keeps its exact prefix and stop token", async () => {
  const h = queueFixture();
  try {
    const outC = collector();
    const r = await runQueue({
      repoRoot: h.dir,
      baselineGate: { argv: ["true"], timeoutSecs: 5, targetSecs: 300 },
      probeSandbox: async () => ({
        exec: async (command, { onLine } = {}) => {
          if (onLine) {
            for (const line of ["== deps", "   PASS deps", "== suite", "   PASS suite", "contract group: PASS — 2 cross-domain pins"]) onLine(line);
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        },
        close: async () => ({}),
      }),
      run: async () => {
        throw new Error("an empty queue must stop before any session runs");
      },
      gh: async () => "[]",
      out: outC.stream,
      errOut: collector().stream,
    });
    assert.deepEqual(keysOf(r), ["exitCode", "stopReason", "summary"]);
    assert.equal(r.exitCode, 0, "main.mts ends with process.exit(queueResult.exitCode) — a drained queue is a natural end");
    assert.equal(r.stopReason, "queue drained", "the pick's own reason is the stop token");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 }, "the four counters are the summary's whole shape");
    assert.equal(
      outC.text(),
      "AFK queue summary — landed 0 · skipped 0 · absorbed 0 · failed 0 · stop: queue drained\n",
      "the one-line summary — exact prefix, counters, stop token — is the parseable artifact of the run",
    );
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("#421 endOfRunSync: nothing to sync is exactly {outcome: 'nothing-to-sync', kind: null, deleted: false, commits: 0, detail: null}", async () => {
  const h = queueFixture();
  try {
    const r = await endOfRunSync({ repoRoot: h.dir, out: collector().stream });
    assert.deepEqual(r, { outcome: "nothing-to-sync", kind: null, deleted: false, commits: 0, detail: null });
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("#421 endOfRunSync: the synced shape the queue branches on — via ff, deleted only after the merge landed, and the onLanded hook's exact argument shape", async () => {
  const h = queueFixture();
  try {
    h.git(["checkout", "-q", "-b", "afk/staging"]);
    writeFileSync(join(h.dir, "work.txt"), "work\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "#99: staged work"]);
    h.git(["checkout", "-q", "main"]);
    const preMergeHead = h.git(["rev-parse", "HEAD"]);
    const stagingTip = h.git(["rev-parse", "afk/staging"]);
    const landed = [];
    const r = await endOfRunSync({
      repoRoot: h.dir,
      onLanded: (hook) => landed.push(hook),
      shapeGate: { argv: ["true"], timeoutSecs: 5 },
      suiteGate: { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 5 },
      out: collector().stream,
    });
    assert.deepEqual(keysOf(r), ["commits", "deleted", "detail", "head", "kind", "outcome", "preMergeHead", "rebaseFrom", "via"]);
    assert.equal(r.outcome, "synced");
    assert.equal(r.kind, null, "a synced boundary carries no refusal kind");
    assert.equal(r.via, "ff");
    assert.equal(r.rebaseFrom, null, "only the rebase landing carries the pre-rebase tip");
    assert.equal(r.deleted, true, "branch -d runs only after the merge landed (#162's ordering)");
    assert.equal(r.commits, 1);
    assert.equal(r.detail, null);
    assert.equal(r.preMergeHead, preMergeHead, "the hook receives the merge result — the only place it is known");
    assert.equal(r.head, stagingTip);
    assert.notEqual(
      spawnSync("git", ["-C", h.dir, "rev-parse", "--verify", "--quiet", "afk/staging"], { encoding: "utf8" }).status,
      0,
      "the staging branch is deleted after the landing",
    );
    assert.equal(landed.length, 1, "the closure hook fires exactly once");
    const hook = landed[0];
    assert.deepEqual(keysOf(hook), ["branch", "commits", "deleted", "head", "hostBranch", "out", "preMergeHead", "rebaseFrom", "via"]);
    assert.equal(hook.via, "ff");
    assert.equal(hook.rebaseFrom, null);
    assert.equal(hook.deleted, true);
    assert.equal(hook.commits, 1);
    assert.equal(hook.branch, "afk/staging");
    assert.equal(hook.hostBranch, "main");
    assert.equal(hook.head, stagingTip);
    assert.equal(hook.preMergeHead, preMergeHead);
    assert.equal(typeof hook.out.write, "function");
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("#421 endOfRunSync: the refusal shape — kind preflight, branch survives, the module's named repair in detail", async () => {
  const h = queueFixture();
  try {
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n");
    const errC = collector();
    const r = await endOfRunSync({ repoRoot: h.dir, out: errC.stream });
    assert.deepEqual(keysOf(r), ["commits", "deleted", "detail", "kind", "outcome", "repair"]);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight");
    assert.equal(r.deleted, false, "a refusal leaves the staging branch in place");
    assert.equal(r.commits, 0);
    assert.match(r.detail, /uncommitted changes/, "the named repair is relayed, never a bare refusal");
    assert.ok(errC.text().includes("uncommitted changes"), "the refusal guide reaches the caller's stream");
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("#421 planEnv: the plan is exactly {forwarded, toDelete, undeclared} — delete-before-fill puts every declared name in toDelete, in declaration order", () => {
  const plan = planEnv({
    declared: ["GH_TOKEN", "TAILSCALE_AUTHKEY"],
    forwards: { GH_TOKEN: "gho_value", TAILSCALE_AUTHKEY: "tskey_value", UNDECLARED_NAME: "x" },
    exclude: ["TAILSCALE_AUTHKEY"],
  });
  assert.deepEqual(keysOf(plan), ["forwarded", "toDelete", "undeclared"]);
  assert.deepEqual(plan.toDelete, ["GH_TOKEN", "TAILSCALE_AUTHKEY"], "every declared name is deleted from ambient first — even a forwarded one, even an excluded one");
  assert.deepEqual(plan.forwarded, { GH_TOKEN: "gho_value" }, "forwarded is declared ∩ supplied, minus the excludes");
  assert.deepEqual(plan.undeclared, ["UNDECLARED_NAME"], "a supplied name outside the declaration is reported, never forwarded");
});

test("#421 planEnv: the plan refuses through ProxyConfigError before any plan is returned", () => {
  assert.throws(() => planEnv({ declared: ["PATH"], forwards: {} }), ProxyConfigError);
  assert.throws(() => planEnv({ declared: ["GH_TOKEN"], forwards: { GH_TOKEN: "" } }), ProxyConfigError);
  assert.throws(() => planEnv({ declared: ["not a name"], forwards: {} }), ProxyConfigError);
});
