/**
 * Seam: the runQueue harness every sibling drives — the env scope that pins
 * AFK_MAX_TICKETS/AFK_MAX_MINUTES for one call, the gate stubs each phase
 * consumes, and the record readers for the artifacts the loop writes.
 */
import { writeFileSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { collector, writeNote } from "./afkqueue-fixture.mjs";
import { agentSession, HEALTHY_SESSION } from "./afkqueue-fakes.mjs";
import { greenProbeSandbox } from "./afkqueue-probe.mjs";
import { runQueue } from "../../src/afkqueue.mjs";
import { QUEUE_GATES } from "../../src/afkq/afkq-constants.mjs";

function applyExtraEnv(extra) {
  const saved = {};
  for (const [key, value] of Object.entries(extra)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return saved;
}

function queueEnvScope({ env, minutesEnv, humanOnlyEnv, extra = {} }, fn) {
  const saved = {
    AFK_MAX_TICKETS: env === undefined ? undefined : process.env.AFK_MAX_TICKETS,
    AFK_MAX_MINUTES: process.env.AFK_MAX_MINUTES,
    AFKREPORT_BASE: process.env.AFKREPORT_BASE,
    AFK_GATE_STAGING: process.env.AFK_GATE_STAGING,
    AFK_HUMAN_ONLY: process.env.AFK_HUMAN_ONLY,
  };
  const savedExtra = applyExtraEnv(extra);
  delete process.env.AFK_HUMAN_ONLY;
  if (humanOnlyEnv !== undefined) process.env.AFK_HUMAN_ONLY = humanOnlyEnv;
  delete process.env.AFKREPORT_BASE;
  if (process.env.AFK_GATE_STAGING === undefined) process.env.AFK_GATE_STAGING = "0";
  delete process.env.AFK_MAX_MINUTES;
  if (minutesEnv !== undefined) process.env.AFK_MAX_MINUTES = minutesEnv;
  if (env !== undefined) process.env.AFK_MAX_TICKETS = env;
  return fn().finally(() => {
    for (const [key, value] of Object.entries({ ...savedExtra, ...saved })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

const rawEvent = (obj) => ({ type: "raw", line: JSON.stringify(obj), iteration: 1, timestamp: new Date() });

function reviewEvents(skill = "code-review", isError = false) {
  const toolCallId = `call_${skill}`;
  return [
    rawEvent({ type: "tool_execution_start", toolCallId, toolName: "skill", args: { name: skill } }),
    rawEvent({ type: "tool_execution_end", toolCallId, toolName: "skill", isError, result: { content: [{ type: "text", text: `Loaded skill '${skill}' from /home/agent/.agents/skills/${skill}/SKILL.md. References inside` }] } }),
  ];
}

function reviewing(run) {
  if (!run) return run;
  return async (args) => {
    for (const event of reviewEvents()) args?.logging?.onAgentStreamEvent?.(event);
    return run(args);
  };
}

async function runQ(h, opts = {}) {
  if (opts.suiteGate && opts.suiteGate.captureArgv === undefined) {
    opts.suiteGate.captureArgv = ["node", "fake-capture.cjs"];
  }
  const { gh, ghBin, run: rawRun, unreviewed = false, agent, sandbox, maxTickets, maxMinutes, now, sessionRetries, sleep, retryBackoffMs = 0, outC = collector(), errC = collector(), env, minutesEnv, humanOnlyEnv, humanOnly, hooks, envExtra } = opts;
  const callQueue = async () => {
    const run = unreviewed ? rawRun : reviewing(rawRun);
    const r = await runQueue({
      repoRoot: h.dir,
      run,
      agent: agent ?? agentSession(HEALTHY_SESSION),
      sandbox,
      gh,
      ghBin,
      maxTickets,
      maxMinutes,
      humanOnly,
      now,
      sessionRetries,
      retryBackoffMs,
      sleep,
      gates: gatesRecord(opts),
      hooks,
      out: outC.stream,
      errOut: errC.stream,
    });
    return { r, out: outC.text(), err: errC.text() };
  };
  return queueEnvScope({ env, minutesEnv, humanOnlyEnv, extra: envExtra }, callQueue);
}

const greenGate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 5 };
const redGate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["false"], timeoutSecs: 5 };
const greenDeepGate = { argv: ["true"], minTickets: 5, timeoutSecs: 5 };

const greenShapeGate = { argv: ["true"], timeoutSecs: 5 };
const greenBaselineGate = { argv: ["true"], timeoutSecs: 5, targetSecs: 300 };
const greenProbeGate = { argv: ["true"], timeoutSecs: 5 };

const redShapeGate = { argv: ["sh", "-c", "echo 'CRITICAL src/hotspot.mjs:12 fn_ccn CCN 25 (was 20)' >&2; exit 1"], timeoutSecs: 5 };

function gateStubs() {
  return { suiteGate: greenGate, shapeGate: greenShapeGate, deepGate: greenDeepGate, baselineGate: greenBaselineGate, probeGate: greenProbeGate, probeSandbox: greenProbeSandbox() };
}

function gatesRecord(opts = {}) {
  const { gates = null } = opts;
  const perGate = QUEUE_GATES.filter((key) => opts[key] !== undefined);
  assert(gates === null || perGate.length === 0, `runQ was handed both a gates record and the per-gate key(s) ${JSON.stringify(perGate)}; the seam hands runQueue one record, so a key beside it names a gate no phase reads`);
  const record = {};
  for (const key of QUEUE_GATES) if (opts[key] !== undefined) record[key] = opts[key];
  return { ...gateStubs(), ...record, ...(gates ?? {}) };
}

function capturingRun({ handler = null, rejected = null } = {}) {
  const captured = [];
  const run = async (opts) => {
    captured.push(opts);
    if (handler) handler(opts);
    if (rejected) throw rejected;
    return { iterations: [{ sessionId: "s1" }] };
  };
  run.captured = captured;
  return run;
}

const writeStatus = (h, body) => writeFileSync(join(h.dir, ".sandcastle", "outbox", "setup-status.txt"), body);
const statusAt = (h) => join(h.dir, ".sandcastle", "outbox", "setup-status.txt");

const baselineRecordOf = (h) => JSON.parse(readFileSync(join(h.dir, ".sandcastle", "host-baseline.json"), "utf8"));
const baselineLines = (err) => (err.match(/^==> AFK baseline: .*$/gm) ?? []);

export { queueEnvScope, runQ, gatesRecord, reviewEvents, rawEvent, greenGate, redGate, greenDeepGate, greenShapeGate, greenBaselineGate, greenProbeGate, redShapeGate, capturingRun, writeStatus, statusAt, baselineRecordOf, baselineLines };
