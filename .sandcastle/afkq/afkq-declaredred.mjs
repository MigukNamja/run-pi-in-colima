import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeRecordFile } from "./afkq-baselinerecord.mjs";
import { DECLARED_RED_FILE, PROBE_BOUND_FALLBACK_SECS } from "./afkq-constants.mjs";
import { readPriorBaseline } from "./afkq-baselinerange.mjs";
import { parseWaivers, waiverFileText } from "./afkq-waivers.mjs";
import { runContainerProbe } from "./afkq-containerprobe.mjs";
import { imageGapSteps, probeRedFailingSteps, probeRedTests } from "./afkq-probered-evidence.mjs";

export function containerFailingSet(root, record) {
  const steps = new Set((record?.failing ?? []).filter((f) => f.outcome === "fail" || f.outcome === "capability").map((f) => f.step));
  const tests = new Set(probeRedTests(root, record).map((t) => t.name));
  return { steps, tests };
}

export function declaredRedBaseline(root, record) {
  const base = containerFailingSet(root, record);
  return {
    version: 1,
    sha: record?.sha ?? null,
    verdict: record?.verdict ?? null,
    steps: [...base.steps].sort(),
    tests: [...base.tests].sort(),
    hostCensus: record?.hostCensus ?? {},
    at: record?.ranAt ?? null,
  };
}

export function writeDeclaredRed(root, baseline, { issueNumber, firstFailure, source = "container probe" }) {
  const path = join(root, ".sandcastle", DECLARED_RED_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeRecordFile(path, {
    ...baseline,
    issueNumber,
    firstFailure,
    source,
    decision: "declare and continue: the night keeps working, and a landing is refused if the container's failing set grows beyond this one",
  });
  return path;
}

const DECIDED = new Set(["pass", "fail", "capability"]);

function mergedCensus(root, baseline) {
  const own = baseline?.hostCensus ?? {};
  const prior = readPriorBaseline(root)?.census ?? {};
  const census = { ...prior, ...own };
  for (const [step, v] of Object.entries(prior)) if (v?.outcome === "pass" && !DECIDED.has(own[step]?.outcome)) census[step] = v;
  return census;
}

export function hostBaselineFor(root, baseline) {
  const census = mergedCensus(root, baseline);
  const text = waiverFileText(root);
  const waived = text === null ? [] : parseWaivers(text).waivers;
  const steps = baseline?.steps ?? [];
  for (const w of waived) if (!steps.includes(w.step) && !DECIDED.has(census[w.step]?.outcome)) census[w.step] = { outcome: "pass" };
  return Object.keys(census).length > 0 ? { record: { census } } : null;
}

export function declaredRedCheck({ root, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, baseline }) {
  const declared = { steps: new Set(baseline.steps), tests: new Set(baseline.tests) };
  const hostBaseline = hostBaselineFor(root, baseline);
  return async ({ commit }) => {
    if (!commit) return { grown: ["the landing candidate had no commit for the container check (fail closed)"] };
    let res = null;
    try {
      res = await runContainerProbe({ root, sandbox, hooks, gate, createSandbox, baseline: hostBaseline, now, errOut, outboxDir, baseSha: commit, checkOnly: true });
    } catch (e) {
      return { grown: [`the container check could not run (${e?.message ?? e}) — a check that cannot say "not worse" cannot authorize a landing`] };
    }
    const record = res?.record;
    if (!record) return { grown: ["the container check produced no record (fail closed)"] };
    if (!["green", "green-modulo-waivers", "red"].includes(record.verdict)) {
      return { grown: [`the container check produced no verdict (${record.verdict}) — an unanswered check is not "not worse"`] };
    }
    const nowS = containerFailingSet(root, record);
    const unchecked = [...declared.steps].filter((s) => !(s in (record.census ?? {})));
    const grown = [
      ...unchecked.map((s) => `the step ${s} was red at launch and did not run in this check — an unchecked step is not a fixed one`),
      ...[...nowS.steps].filter((s) => !declared.steps.has(s)).map((s) => `the step ${s} fails now and did not at launch`),
      ...[...nowS.tests].filter((t) => !declared.tests.has(t)).map((t) => `the test ${t} fails now and did not at launch`),
    ];
    return { grown, record };
  };
}

export function probeRedSummary(record) {
  const steps = probeRedFailingSteps(record);
  return steps.length ? steps.join(", ") : "suite";
}

export function probeRepairable(probe, state, humanOnly = true) {
  const record = probe?.record;
  if (state.probeRepairUsed) return false;
  if (record?.verdict !== "red") return false;
  if ((record.failing ?? []).some((f) => f.outcome === "fail")) return true;
  return !humanOnly && imageGapSteps(record).length > 0;
}

export function defaultProbeGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_PROBE_TIMEOUT_SECS ?? "", 10);
  return {
    argv: ["npm", "run", "verify", "--", "--all", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : PROBE_BOUND_FALLBACK_SECS,
  };
}

export async function defaultProbeSandbox(opts) {
  const mod = await import("@ai-hero/sandcastle");
  return mod.createSandbox(opts);
}
