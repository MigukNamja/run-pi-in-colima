import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeRecordFile } from "./afkq-baselinerecord.mjs";
import { DECLARED_RED_FILE, PROBE_BOUND_FALLBACK_SECS } from "./afkq-constants.mjs";
import { readPriorBaseline } from "./afkq-baselinerange.mjs";
import { parseWaivers, waiverFileText } from "./afkq-waivers.mjs";
import { runContainerProbe } from "./afkq-containerprobe.mjs";
import { imageGapSteps, probeRedFailingSteps, probeRedTests } from "./afkq-probered-evidence.mjs";

export function containerFailingSet(root, record) {
  assert(typeof root === "string" && root.length > 0, `containerFailingSet reads the container's captured transcript under ${JSON.stringify(root)} to name the tests the probe failed, and a declared red gathered from no tree would name tests no run produced`);
  assert(record?.failing === undefined || Array.isArray(record.failing), `containerFailingSet declares red from the steps the container probe marked fail or capability, and the record it was handed carries failing as ${typeof record?.failing}; a failing set that is not a list declares a red with no steps in it`);
  const steps = new Set((record?.failing ?? []).filter((f) => f.outcome === "fail" || f.outcome === "capability").map((f) => f.step));
  const tests = new Set(probeRedTests(root, record).map((t) => t.name));
  return { steps, tests };
}

export function declaredRedBaseline(root, record) {
  const base = containerFailingSet(root, record);
  assert(["object", "undefined"].includes(typeof record?.hostCensus), `declaredRedBaseline carries the host's census into the declared record so hostBaselineFor can tell which steps the host has already passed, and the record it was handed carries hostCensus as ${typeof record?.hostCensus}; anything else would be spread over the previous night's census as characters`);
  const declared = {
    version: 1,
    sha: record?.sha ?? null,
    verdict: record?.verdict ?? null,
    steps: [...base.steps].sort(),
    tests: [...base.tests].sort(),
    hostCensus: record?.hostCensus ?? {},
    at: record?.ranAt ?? null,
  };
  assert(Array.isArray(declared.steps) && Array.isArray(declared.tests), `the declared red is written to .sandcastle/${DECLARED_RED_FILE} and read back by the landing check, which builds its Sets off steps and tests; a declared red missing either list would refuse the landing for every step it was written to excuse`);
  return declared;
}

export function writeDeclaredRed(root, baseline, { issueNumber, firstFailure, source = "container probe" }) {
  assert(typeof baseline === "object" && baseline !== null, `writeDeclaredRed spreads the declared red into .sandcastle/${DECLARED_RED_FILE}, which the boundary reads back to decide whether a landing may publish; it was handed ${JSON.stringify(baseline)}, and a declared red that is not a record writes a file that excuses nothing`);
  assert(issueNumber === null || Number.isInteger(issueNumber), `the declared red names the repair issue it came from as ${JSON.stringify(issueNumber)}, and a number that is not one sends the reader to a ticket the tracker never filed`);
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
  assert(typeof baseline === "object" || baseline === undefined, `mergedCensus merges the declared red's host census into the host baseline the container is judged against, and it was handed that declared red as ${typeof baseline}; anything else would spread into the host baseline one character at a time`);
  const own = baseline?.hostCensus ?? {};
  const prior = readPriorBaseline(root)?.census ?? {};
  assert(prior === null || typeof prior === "object", `mergedCensus spreads the previous night's census under this one, and a census that is not an object would leave the host baseline without the steps the host already passed`);
  const census = { ...prior, ...own };
  for (const [step, v] of Object.entries(prior)) if (v?.outcome === "pass" && !DECIDED.has(own[step]?.outcome)) census[step] = v;
  return census;
}

export function hostBaselineFor(root, baseline) {
  const census = mergedCensus(root, baseline);
  const text = waiverFileText(root);
  const waived = text === null ? [] : parseWaivers(text).waivers;
  assert(Array.isArray(waived), `hostBaselineFor turns every waiver the file survived into a host pass for a step the census has not decided, and parseWaivers answered ${typeof waived}; a set that is not a list would credit the host with waivers nobody wrote`);
  const steps = baseline?.steps ?? [];
  assert(baseline === undefined || baseline.steps === undefined || Array.isArray(baseline.steps), `hostBaselineFor excuses a waived step only when it is not already in the declared red's steps, and the declared red it was handed carries steps as ${typeof baseline?.steps}; a set that is not a list would excuse steps it was written to refuse`);
  for (const w of waived) if (!steps.includes(w.step) && !DECIDED.has(census[w.step]?.outcome)) census[w.step] = { outcome: "pass" };
  return Object.keys(census).length > 0 ? { record: { census } } : null;
}

export function declaredRedCheck({ root, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, baseline }) {
  assert(Array.isArray(baseline.steps) && Array.isArray(baseline.tests), `declaredRedCheck refuses a landing only when the container's failing set grows beyond the steps and tests declared at launch, and a declared red missing either list would read every failure the night started with as a new one`);
  assert(typeof now === "function", `declaredRedCheck re-probes the landing candidate under the launch's clock and stamps the record it reads back with it, and now arrived as ${typeof now}; a check that cannot say when it ran cannot say the container was re-probed on this tree`);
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
  assert(typeof record === "object", `probeRedSummary names the container's red in the repair issue's first-failure line and in the queue's banner, and it was handed the probe's record as ${typeof record}`);
  const steps = probeRedFailingSteps(record);
  assert(steps.every((s) => typeof s === "string"), `every name in the summary is a step the operator can find in the verify output, and a name that is not one prints a blank where the failing step belongs`);
  return steps.length ? steps.join(", ") : "suite";
}

export function probeRepairable(probe, state, humanOnly = true) {
  assert(probe === undefined || typeof probe === "object", `probeRepairable decides whether the night buys its one repair run for the container's red, and it was handed the probe as ${typeof probe}; anything else buys a repair run for a probe that never came back`);
  assert(typeof state === "object" && state !== null, `probeRepairable reads state.probeRepairUsed to stop a second repair run for the same night, and the night's state arrived as ${typeof state}; anything else would spend the repair run twice`);
  const record = probe?.record;
  if (state.probeRepairUsed) return false;
  if (record?.verdict !== "red") return false;
  if ((record.failing ?? []).some((f) => f.outcome === "fail")) return true;
  return !humanOnly && imageGapSteps(record).length > 0;
}

export function defaultProbeGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_PROBE_TIMEOUT_SECS ?? "", 10);
  const gate = {
    argv: ["npm", "run", "verify", "--", "--all", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : PROBE_BOUND_FALLBACK_SECS,
  };
  assert(Array.isArray(gate.argv) && gate.argv.length > 0, `the default probe gate is the command the container probe runs when the launch names no gate of its own, and runContainerProbe reads a gate with no argv as misconfigured and runs no attempt at all`);
  assert(Number.isInteger(gate.timeoutSecs) && gate.timeoutSecs > 0, `the default probe gate bounds the container's run at ${gate.timeoutSecs}s, which both the probe's own timer and the record's bound line need as a whole number of seconds above zero`);
  return gate;
}

export async function defaultProbeSandbox(opts) {
  assert(typeof opts === "object" && opts !== null, `defaultProbeSandbox starts the probe's container on the branch and tree the caller names (${JSON.stringify(opts)}), and a provisioner called with nothing would build a container off no tree at all`);
  const mod = await import("@ai-hero/sandcastle");
  assert(typeof mod.createSandbox === "function", `defaultProbeSandbox hands the launcher's probe a container through @ai-hero/sandcastle's createSandbox, and the provisioner it imported arrived as ${typeof mod.createSandbox}; the probe would run no attempt at all`);
  return mod.createSandbox(opts);
}
