import { join } from "node:path";
import { candidateHostGatePrecheck, runCandidateHostGate } from "../afksync.mjs";
import { probeExecBounded, probeTeardown } from "./afkq-probeartifact.mjs";
import { probeLogText } from "./afkq-proberefusal.mjs";
import { classifyProbeAttempt, misconfiguredProbeVerdict } from "./afkq-probeverdict.mjs";
import { parseWaivers, probeHostWaiverRefusals, waiverFileText } from "./afkq-waivers.mjs";

export const CANDIDATE_BRANCH_PREFIX = "afk/candidate-";

export function candidateWaivers({ root, now, baselineCensus, errOut }) {
  const text = waiverFileText(root);
  const read = text === null ? { waivers: [], refusals: [] } : parseWaivers(text, { nowMs: now() });
  const { waivers } = probeHostWaiverRefusals(read.waivers, baselineCensus);
  if (read.refusals.length > 0) {
    errOut.write(`AFK queue: the waiver file refused ${read.refusals.length} entr${read.refusals.length === 1 ? "y" : "ies"}: ${read.refusals.map((r) => `${r.step ?? `#${r.index}`} (${r.why})`).join("; ")} — refused waivers are not honored; the steps' failures count.\n`);
  }
  return { waivers, refusals: read.refusals };
}

export async function runCandidateAttempt({ root, cand, sandbox, hooks, gate, createSandbox, stamp, attempt, now }) {
  const branch = `${CANDIDATE_BRANCH_PREFIX}${stamp}-a${attempt}`;
  const log = join(".sandcastle", "logs", `candidate-${stamp}-a${attempt}.log`);
  const logPath = join(root, log);
  const startedAt = new Date(now()).toISOString();
  const startedMs = now();
  let handle = null;
  let a = null;
  try {
    handle = await createSandbox({ branch, baseBranch: cand.sha, cwd: root, sandbox, hooks });
  } catch (e) {
    a = { status: -1, timedOut: false, error: `the candidate sandbox could not start: ${e?.message ?? e}`, output: "" };
  }
  if (handle) a = await probeExecBounded({ sandbox: handle, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath });
  a.output = probeLogText(logPath);
  a.log = log;
  a.startedAt = startedAt;
  a.finishedAt = new Date(now()).toISOString();
  a.durationSecs = a.durationSecs ?? Math.round((now() - startedMs) / 1000);
  const cls = classifyProbeAttempt(a);
  return {
    handle,
    branch,
    attempt: { verdict: cls.verdict, durationSecs: a.durationSecs, startedAt, finishedAt: a.finishedAt, log },
    last: { ...cls, durationSecs: a.durationSecs },
  };
}

export async function runCandidateContainer({ root, cand, sandbox, hooks, gate, createSandbox, stamp, budget, now, errOut }) {
  const attempts = [];
  const misconfigured = misconfiguredProbeVerdict(gate);
  let last = misconfigured;
  let live = { handle: null, branch: null };
  if (misconfigured) return { attempts, last };
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (budget.used >= budget.cap) {
        budget.skipped.push(`container attempt ${attempt}`);
        break;
      }
      budget.used++;
      const one = await runCandidateAttempt({ root, cand, sandbox, hooks, gate, createSandbox, stamp, attempt, now });
      live = { handle: one.handle, branch: one.branch };
      attempts.push(one.attempt);
      last = one.last;
      if (last.verdict !== "unknown" || attempt === 2) break;
      errOut.write(`AFK queue: the candidate's container run could not produce a verdict (unknown: ${last.note ?? "no cause named"}) — retrying once.\n`);
      await probeTeardown({ ...live, root });
      live = { handle: null, branch: null };
    }
  } finally {
    await probeTeardown({ ...live, root });
  }
  return { attempts, last };
}

export async function runCandidateHostPhase({ root, cand, hostGate, containerVerdict, budget, now, errOut }) {
  const host = { verdict: "not-run", durationSecs: 0, reused: false, census: null, refusal: null, why: null };
  let hostRefusal = null;
  let hostTranscript = null;
  if (containerVerdict === "red") {
    host.why = "the container red pre-empts it — the cheap failure names the regression; the boundary's own gates judge the landing when the repair lands";
  } else if (budget.used >= budget.cap) {
    budget.skipped.push("host run");
    host.why = "the whole-tree execution budget is exhausted";
  } else {
    const pre = candidateHostGatePrecheck({ root, tip: cand.sha, head: cand.mainTip, tree: cand.tree, gate: hostGate });
    if (pre.refusal) {
      hostRefusal = pre.refusal;
      host.verdict = "red";
      host.refusal = { kind: pre.refusal.kind, detail: pre.refusal.detail };
    } else if (pre.reused) {
      host.verdict = "green";
      host.reused = true;
    } else {
      budget.used++;
      const startedMs = now();
      const r = await runCandidateHostGate({ root, tree: cand.tree, tip: cand.sha, head: cand.mainTip, gate: hostGate, out: errOut, commit: cand.sha });
      host.durationSecs = Math.round((now() - startedMs) / 1000);
      if (r.refusal) {
        hostRefusal = r.refusal;
        host.verdict = "red";
        host.refusal = { kind: r.refusal.kind, detail: r.refusal.detail };
      } else {
        hostTranscript = r.transcript;
        host.verdict = "green";
      }
    }
  }
  return { host, hostRefusal, hostTranscript };
}
