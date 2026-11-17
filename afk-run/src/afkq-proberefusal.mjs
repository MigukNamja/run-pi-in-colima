import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROBE_ARTIFACT, PROBE_RECORD } from "./afkq-constants.mjs";
import { probeExecBounded, probeTeardown } from "./afkq-probeartifact.mjs";
import { classifyProbeAttempt } from "./afkq-probeverdict.mjs";

export const PROBE_BRANCH_PREFIX = "afk/probe-";

export function probeFailureText(f) {
  return f.outcome === "capability" ? `${f.step} cannot run here: ${f.install ?? "unparsed"}` : f.step;
}

export function probeContainerOnlySteps(unwaivered, differential) {
  return unwaivered.filter((f) => differential.find((d) => d.step === f.step)?.bucket === "container-only").map((f) => f.step);
}

export function probeRedDetail(unwaivered, differential) {
  const containerOnly = probeContainerOnlySteps(unwaivered, differential);
  const steps = unwaivered.map(probeFailureText).join(", ") || "suite";
  return `${steps}${containerOnly.length > 0 ? ` (container-only: ${containerOnly.join(", ")})` : ""}`;
}

export function probeNoVerdictDetail(last, retried) {
  return `no verdict${retried ? " after one retry" : ""} (${last.note ?? "killed, crashed or lost"})`;
}

export function probeRefusalDetail({ verdict, unwaivered, differential, last, retried }) {
  return verdict === "red" ? probeRedDetail(unwaivered, differential) : probeNoVerdictDetail(last, retried);
}

export function probeRefusal({ verdict, last, unwaivered, differential, sha, attempts, retried, record = null }) {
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

export function probeLogText(logPath) {
  try {
    return readFileSync(logPath, "utf8");
  } catch {
    return "";
  }
}

export async function runProbeAttempt({ root, gate, sandbox, hooks, createSandbox, sha, branch, log, now, onHandle }) {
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
  a.output = probeLogText(logPath);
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
