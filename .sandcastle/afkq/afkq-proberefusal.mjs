import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { PROBE_ARTIFACT, PROBE_RECORD } from "./afkq-constants.mjs";
import { probeExecBounded, probeTeardown } from "./afkq-probeartifact.mjs";
import { classifyProbeAttempt } from "./afkq-probeverdict.mjs";

export const PROBE_BRANCH_PREFIX = "afk/probe-";

export function probeFailureText(f) {
  assert(typeof f?.step === "string" && f.step.length > 0, `probeFailureText names the step ${JSON.stringify(f?.step)} the container probe could not get through`);
  const text = f.outcome === "capability" ? `${f.step} cannot run here: ${f.install ?? "unparsed"}` : f.step;
  assert(text.length > 0, `probeFailureText described the failure as ${JSON.stringify(text)}; a blank step leaves the red detail naming nothing`);
  return text;
}

export function probeContainerOnlySteps(unwaivered, differential) {
  assert(Array.isArray(unwaivered) && Array.isArray(differential), `probeContainerOnlySteps picks the container-only steps out of ${JSON.stringify(unwaivered)} against the host/container differential`);
  const steps = unwaivered.filter((f) => differential.find((d) => d.step === f.step)?.bucket === "container-only").map((f) => f.step);
  assert(steps.every((s) => typeof s === "string" && s.length > 0), `probeContainerOnlySteps named ${JSON.stringify(steps)} as container-only, and the red detail joins them into one sentence`);
  return steps;
}

export function probeRedDetail(unwaivered, differential) {
  assert(Array.isArray(unwaivered), `probeRedDetail describes the container probe's red from the ${JSON.stringify(unwaivered)} step(s) still unwaivered`);
  const containerOnly = probeContainerOnlySteps(unwaivered, differential);
  const steps = unwaivered.map(probeFailureText).join(", ") || "suite";
  const detail = `${steps}${containerOnly.length > 0 ? ` (container-only: ${containerOnly.join(", ")})` : ""}`;
  assert(detail.length > 0, `probeRedDetail described the red as ${JSON.stringify(detail)}, and a blank detail is a refusal the human cannot read`);
  return detail;
}

export function probeNoVerdictDetail(last, retried) {
  assert(last && typeof last === "object", `probeNoVerdictDetail explains the probe's ${JSON.stringify(last?.note)} to the human, reading the last attempt off the record`);
  assert(retried === undefined || typeof retried === "boolean", `probeNoVerdictDetail says whether the probe was retried once (${JSON.stringify(retried)}), and a probe with no verdict is retried once or not at all`);
  return `no verdict${retried ? " after one retry" : ""} (${last.note ?? "killed, crashed or lost"})`;
}

export function probeRefusalDetail({ verdict, unwaivered, differential, last, retried }) {
  assert(Array.isArray(unwaivered) && Array.isArray(differential), `probeRefusalDetail describes the probe's ${JSON.stringify(verdict)} from the steps still unwaivered against the host/container differential`);
  const detail = verdict === "red" ? probeRedDetail(unwaivered, differential) : probeNoVerdictDetail(last, retried);
  assert(detail.length > 0, `probeRefusalDetail described the probe's ${JSON.stringify(verdict)} as ${JSON.stringify(detail)}`);
  return detail;
}

export function probeRefusal({ verdict, last, unwaivered, differential, sha, attempts, retried, record = null }) {
  assert(Array.isArray(attempts), `probeRefusal names the captured log of the probe's last attempt, and the attempts arrived as ${typeof attempts}`);
  assert(last && typeof last === "object", `probeRefusal classifies the probe's ${JSON.stringify(verdict)} under the kind the last attempt gave, ${JSON.stringify(last?.kind)}`);
  const detail = probeRefusalDetail({ verdict, unwaivered, differential, last, retried });
  return {
    refusal: {
      kind: last.kind ?? "unknown",
      detail: `container probe ${verdict} at ${String(sha).slice(0, 12)}: ${detail} — captured output: ${attempts.at(-1)?.log ?? "(none)"}; record: .sandcastle/${PROBE_RECORD}; artifact: .sandcastle/outbox/${PROBE_ARTIFACT}`,
    },
    stopReason: `container probe ${verdict === "unknown" ? "unknown — treated as red" : "red"} — no ticket session starts until the repair path has run`,
    record,
  };
}

export function probeLogText(root, logPath) {
  assert(typeof logPath === "string" && logPath.length > 0, `probeLogText reads back the container probe's captured output from ${JSON.stringify(logPath)}`);
  assert(logPath.includes(".sandcastle"), `probeLogText reads the container probe's captured output back from ${JSON.stringify(logPath)}, which the run writes under .sandcastle/logs`);
  const full = resolve(root, logPath);
  assert(full === root || full.startsWith(root + sep), `probeLogText reads ${JSON.stringify(logPath)}, resolved under ${JSON.stringify(root)}, and a capture that resolves outside that tree is not this run's probe output`);
  try {
    return readFileSync(full, "utf8");
  } catch {
    return "";
  }
}

export async function runProbeAttempt({ root, gate, sandbox, hooks, createSandbox, sha, branch, log, now, onHandle }) {
  assert(gate && Array.isArray(gate.argv) && gate.argv.length > 0, `runProbeAttempt runs the container probe's gate ${JSON.stringify(gate?.argv)} inside the probe sandbox`);
  assert(typeof now === "function", `runProbeAttempt times the probe against the run's own clock, which arrived as ${typeof now}`);
  const logPath = join(root, log);
  const startedAt = new Date(now()).toISOString();
  const startedMs = now();
  let handle = null;
  let a = null;
  try {
    handle = await createSandbox({ branch, baseBranch: sha, cwd: root, sandbox, hooks });
  } catch (e) {
    a = { status: -1, timedOut: false, error: `the probe sandbox could not start: ${e?.message ?? e}`, output: "" };
  }
  onHandle(handle);
  if (handle) a = await probeExecBounded({ sandbox: handle, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath });
  a.output = probeLogText(root, logPath);
  a.log = log;
  a.startedAt = startedAt;
  a.finishedAt = new Date(now()).toISOString();
  a.durationSecs = a.durationSecs ?? Math.round((now() - startedMs) / 1000);
  const cls = classifyProbeAttempt(a);
  return {
    handle,
    last: { ...cls, durationSecs: a.durationSecs },
    attempt: { verdict: cls.verdict, durationSecs: a.durationSecs, startedAt, finishedAt: a.finishedAt, log },
  };
}

export async function runProbeAttempts({ root, gate, sandbox, hooks, createSandbox, sha, stamp, now, errOut }) {
  assert(typeof stamp === "string" && stamp.length > 0, `runProbeAttempts names its probe branches and logs after ${JSON.stringify(stamp)}`);
  assert(root && typeof root === "string", `runProbeAttempts runs the probe under ${JSON.stringify(root)} and tears the branch down once it has a verdict`);
  const attempts = [];
  let last = null;
  let live = { handle: null, branch: null };
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const branch = `${PROBE_BRANCH_PREFIX}${stamp}-a${attempt}`;
      const log = join(".sandcastle", "logs", `probe-${stamp}-a${attempt}.log`);
      live = { handle: null, branch };
      const one = await runProbeAttempt({
        root,
        gate,
        sandbox,
        hooks,
        createSandbox,
        sha,
        branch,
        log,
        now,
        onHandle: (handle) => {
          live = { handle, branch };
        },
      });
      attempts.push(one.attempt);
      last = one.last;
      if (last.verdict !== "unknown" || attempt === 2) break;
      errOut.write(`AFK queue: the container probe could not produce a verdict (unknown: ${last.note ?? "no cause named"}) — retrying once.\n`);
      await probeTeardown({ handle: one.handle, branch, root });
      live = { handle: null, branch: null };
    }
  } finally {
    await probeTeardown({ ...live, root });
  }
  return { attempts, last };
}
