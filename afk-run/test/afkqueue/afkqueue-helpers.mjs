/**
 * Seam: the afkqueue suite family's one import surface. Each sibling test file
 * gets its fixtures, fakes, gate stubs and record readers from here, and the
 * barrel re-exports the module bindings the suites exercise so a sibling's
 * header names one kit, not a tree of paths.
 */
export {
  buildAbsorbPrompt,
  buildMainRedRepairPrompt,
  buildRepairPrompt,
  buildTicketPrompt,
  boundaryFloorSecs,
  CANDIDATE_BUDGET_CAP,
  candidateDifferential,
  defaultBaselineGate,
  defaultProbeGate,
  landedIssueNumbers,
  parseBaselineOutput,
  parseWaivers,
  pickNext,
  probeDifferential,
  probeHostWaiverRefusals,
  probeVerdict,
  runQueue,
  selectLandingCandidate,
  stagingStranded,
} from "../../src/afkqueue.mjs";
export { coverageVerdictRefusal, deepGateRequired, mergeBlockedLabel, STAGING_BRANCH, writeDeepRequired } from "../../src/afksync.mjs";
export { ROOT, BRANCH, fixture, collector, writeNote, noteAt, commitLandedTicket, seeded, withFlag } from "./afkqueue-fixture.mjs";
export { ghFlag, issueNumber, applyIssueEdit, GH_HANDLERS, fakeGh, fakeRun, agentSession, HEALTHY_SESSION, ERRORED_SESSION, SESSION, sessionOf } from "./afkqueue-fakes.mjs";
export { queueEnvScope, runQ, reviewEvents, rawEvent, greenGate, redGate, greenDeepGate, greenShapeGate, greenBaselineGate, greenProbeGate, redShapeGate, capturingRun, writeStatus, statusAt, baselineRecordOf, baselineLines } from "./afkqueue-runq.mjs";
export { PROBE_GREEN_OUTPUT, PROBE_RED_OUTPUT, replaySandbox, greenProbeSandbox, localExecProbeSandbox, probeRecordOf, probeArtifactOf, probeLines } from "./afkqueue-probe.mjs";
export { candidateRecordOf, plantCapture, candidateArtifactOf, candidateLines, onceRedShapeGate, censusHostGate, routedCensusSandbox } from "./afkqueue-candidate.mjs";
