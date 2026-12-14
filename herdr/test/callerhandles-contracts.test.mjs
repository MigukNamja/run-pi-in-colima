import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { sessionPaths, buildResumeArgv, resumeArgvRejection, RESUME_HINT } from "../src/herdr-broker/herdr-broker.mjs";
import { keysOf, collector, queueFixture } from "./callerhandles-fixture.mjs";
import { runQueue } from "../../afk-run/src/afkqueue.mjs";
import { planEnv } from "../../credential-proxy/src/forwards.mjs";
import { ProxyConfigError } from "../../credential-proxy/src/proxylifecycle/proxylifecycle.mjs";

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
