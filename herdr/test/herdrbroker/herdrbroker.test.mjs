import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { hello } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");
const LIVE_MODULE = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", "herdr-broker", "herdr-broker.mjs");

const FROZEN_SURFACE = {
  types: {
    ALLOWED_METHODS: "object",
    ALLOWED_STATES: "object",
    CONTAINER_INSPECT_TIMEOUT_MS: "number",
    CONTAINER_REMOVAL_POLL_MS: "number",
    CONTAINER_SESSION_DIR: "string",
    DEFAULT_MAX_BUFFER_BYTES: "number",
    DEFAULT_MAX_CONNECTIONS: "number",
    DEFAULT_MAX_FRAMES_PER_CONNECTION: "number",
    HELLO_METHOD: "string",
    RESUME_HINT: "string",
    STRIPPED_KEYS: "object",
    UPSTREAM_TIMEOUT_MS: "number",
    buildResumeArgv: "function",
    classifyInspectOutcome: "function",
    constantTimeEqual: "function",
    errorFrameLine: "function",
    generateToken: "function",
    resumeArgvRejection: "function",
    sanitizeReport: "function",
    sessionPaths: "function",
    sessionPrefixHolds: "function",
    startHerdrBroker: "function",
  },
  values: {
    ALLOWED_METHODS: ["pane.report_agent", "pane.release_agent"],
    ALLOWED_STATES: ["idle", "working", "blocked", "unknown"],
    STRIPPED_KEYS: ["agent_session_id", "agent_session_path", "resume_argv"],
    HELLO_METHOD: "broker.hello",
    CONTAINER_INSPECT_TIMEOUT_MS: 5000,
    CONTAINER_REMOVAL_POLL_MS: 10000,
    UPSTREAM_TIMEOUT_MS: 5000,
    DEFAULT_MAX_CONNECTIONS: 16,
    DEFAULT_MAX_FRAMES_PER_CONNECTION: 128,
    DEFAULT_MAX_BUFFER_BYTES: 1048576,
    CONTAINER_SESSION_DIR: "/home/agent/workspace/.sandcastle/pi-sessions",
  },
};

test("shipped module exists live, byte-identical to the herdr folder source", () => {
  assert.equal(readFileSync(LIVE_MODULE, "utf8"), readFileSync(BROKER_SRC, "utf8"), "live .sandcastle/herdr-broker/herdr-broker.mjs must stay byte-identical to herdr/src/herdr-broker/herdr-broker.mjs");
});

test("#409: the public surface is frozen — the split may move code, never rename or drop an export", async () => {
  const mod = await import(BROKER_SRC);
  assert.deepEqual(
    {
      types: Object.fromEntries(Object.keys(mod).sort().map((k) => [k, typeof mod[k]])),
      values: {
        ALLOWED_METHODS: [...mod.ALLOWED_METHODS],
        ALLOWED_STATES: [...mod.ALLOWED_STATES],
        STRIPPED_KEYS: [...mod.STRIPPED_KEYS],
        HELLO_METHOD: mod.HELLO_METHOD,
        CONTAINER_INSPECT_TIMEOUT_MS: mod.CONTAINER_INSPECT_TIMEOUT_MS,
        CONTAINER_REMOVAL_POLL_MS: mod.CONTAINER_REMOVAL_POLL_MS,
        UPSTREAM_TIMEOUT_MS: mod.UPSTREAM_TIMEOUT_MS,
        DEFAULT_MAX_CONNECTIONS: mod.DEFAULT_MAX_CONNECTIONS,
        DEFAULT_MAX_FRAMES_PER_CONNECTION: mod.DEFAULT_MAX_FRAMES_PER_CONNECTION,
        DEFAULT_MAX_BUFFER_BYTES: mod.DEFAULT_MAX_BUFFER_BYTES,
        CONTAINER_SESSION_DIR: mod.CONTAINER_SESSION_DIR,
      },
    },
    FROZEN_SURFACE,
    "the public surface is frozen — the split may move code, never rename, drop or revalue an export",
  );
});

test("#409: a broker that skips a factory fails loudly at start, never at the first frame", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const siblings = dirname(BROKER_SRC);
    const { createContext, assertWired, WIRED_SLOTS } = await import(pathToFileURL(join(siblings, "herdr-broker-context.mjs")).href);
    const ctx = createContext({ socketPath: join(dir, "s.sock"), paneId: "p" });
    assert.throws(() => assertWired(ctx), /broker wiring incomplete: /, "a bare context must be refused, not used");
    assert.ok(WIRED_SLOTS.includes("handleRequest") && WIRED_SLOTS.includes("stop"), "the slot list covers the late-bound request gate and the listener lifecycle");
    const { attachAuth } = await import(pathToFileURL(join(siblings, "herdr-broker-auth.mjs")).href);
    const { attachPauseGate } = await import(pathToFileURL(join(siblings, "herdr-broker-pause.mjs")).href);
    attachAuth(ctx);
    attachPauseGate(ctx);
    const err = (() => {
      try {
        assertWired(ctx);
        return null;
      } catch (e) {
        return e;
      }
    })();
    assert.ok(err instanceof TypeError, "a partial wiring must still throw");
    assert.ok(!/handleHello|pause|resume/.test(err.message), `the throw must name only the slots actually missing, got: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#409: the container-side fork ships beside the live module — the fork suite owns its transport-only diff", () => {
  const FORK = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
  assert.ok(existsSync(FORK), `the provisioned fork must exist beside the live module at ${FORK}`);
  assert.match(readFileSync(FORK, "utf8"), /HERDR_INTEGRATION_VERSION/, "the fork carries the integration-version drift marker the fork suite pins");
});
