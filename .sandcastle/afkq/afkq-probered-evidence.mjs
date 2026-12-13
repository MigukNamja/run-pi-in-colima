import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBaselineOutput } from "./afkq-baselineparse.mjs";
import { PROBE_ARTIFACT, PROBE_RECORD } from "./afkq-constants.mjs";

export const PROBE_RED_TAG = "afk:probe-red";

export function imageGapSteps(record) {
  assert(typeof record === "object", `imageGapSteps reads the container probe's record as ${typeof record} to tell an image gap from a suite failure`);
  assert(typeof record.differential === "object" || record.differential === undefined, `imageGapSteps compares the ${typeof record.differential} the probe ran between host and container`);
  const containerOnly = new Set((record?.differential ?? []).filter((d) => d.bucket === "container-only").map((d) => d.step));
  return (record?.failing ?? []).filter((f) => f.outcome === "capability" && containerOnly.has(f.step));
}

export function probeRedFailingSteps(record) {
  assert(typeof record === "object", `probeRedFailingSteps names the steps the container probe's record as ${typeof record} failed`);
  assert(typeof record.failing === "object" || record.failing === undefined, `probeRedFailingSteps reads the ${typeof record.failing} set the probe parsed out of the container's run`);
  return (record?.failing ?? []).map((f) => f.step);
}

export function probeRedTests(root, record) {
  assert(typeof root === "string", `probeRedTests reads the probe's captured log under ${JSON.stringify(root)}`);
  assert(typeof record === "object", `probeRedTests reads the last of the ${typeof record.logs} captures the probe kept`);
  const log = Array.isArray(record?.logs) ? record.logs.at(-1) ?? null : null;
  if (!log) return [];
  try {
    return parseBaselineOutput(readFileSync(join(root, log), "utf8")).failures ?? [];
  } catch {
    return [];
  }
}

export function probeRedEvidence(root, record, humanOnly = true) {
  assert(typeof root === "string", `probeRedEvidence gathers the container probe's red evidence under ${JSON.stringify(root)}`);
  assert(typeof record === "object", `probeRedEvidence turns the probe's record as ${typeof record} into the lines the repair issue carries`);
  const steps = probeRedFailingSteps(record);
  const lines = [`- failing steps: ${steps.join(", ") || "suite"}`];
  for (const d of (record?.differential ?? []).filter((x) => steps.includes(x.step))) {
    lines.push(`- differential: \`${d.step}\` ran ${d.host} on the host and ${d.container} in the container — ${d.bucket}`);
  }
  const tests = probeRedTests(root, record);
  if (tests.length) {
    lines.push("- failing tests:");
    for (const f of tests) lines.push(`    - ${f.name}${f.reason ? ` — ${f.reason}` : ""}`);
  }
  if (humanOnly) {
    lines.push("- install lines are filtered out as capability: a step the container cannot run is an image gap, never a suite failure to chase in the tree");
    return lines;
  }
  for (const f of imageGapSteps(record)) lines.push(`- image gap: \`${f.step}\` cannot run in the container: ${f.install ?? "unparsed"} — the host runs it, so the image definition is what is missing`);
  return lines;
}

export function probeRedTitle(record) {
  assert(typeof record === "object", `probeRedTitle names the container probe's red after the ${typeof record} it came back as`);
  assert(typeof record.failing === "object" || record.failing === undefined, `probeRedTitle reads the ${typeof record.failing} the probe failed on`);
  const step = probeRedFailingSteps(record)[0];
  return step ? `AFK container probe is red — ${step}` : "AFK container probe is red";
}

export function probeRedIssueBody({ sha, record, evidence }) {
  assert(Array.isArray(evidence), `probeRedIssueBody puts the ${typeof evidence} lines the launcher gathered into the repair issue's body`);
  assert(typeof sha === "string", `probeRedIssueBody attributes the container's red to ${JSON.stringify(String(sha).slice(0, 12))}, the tree it ran on`);
  const baseline = record.baseline;
  return [
    `<!-- ${PROBE_RED_TAG} -->`,
    "The launch's container probe is red: the same tree passed the host baseline green moments earlier, so this is the container's own verdict about the tree. Every invocation after this one re-probes before its first session, so a tree that stays red keeps stopping every night until it is fixed. This issue is that repair's own ticket (#627): the launcher's one probe-red repair run works from the evidence below, commits `probe-red: <what changed>` — never a `#<n>:` subject (closure derives from `#<n>:` prefixes, so a borrowed number would silently close a ticket the repair only patched) — and lands only through the boundary's whole-tree gate, judged by the same run as anything else. A green landing is followed by one more probe of the repaired tree, because the container verdict is the claim the repair exists for. A repair that does not go green lands nothing, and this issue stays open carrying the refusal.",
    "",
    `- probe: ${record.verdict} at ${String(sha).slice(0, 12)} (${record.durationSecs}s, bound ${record.boundSecs}s)`,
    `- host baseline: ${baseline?.verdict ?? "unknown"}${Number.isFinite(baseline?.durationSecs) ? ` (${baseline.durationSecs}s)` : ""} — the container-only failure is a flake or a container-visible defect, not a tree only the host sees`,
    ...evidence,
    `- captured output: ${Array.isArray(record.logs) ? record.logs.at(-1) ?? "(none)" : "(none)"} (machine-local)`,
    `- record: .sandcastle/${PROBE_RECORD} (machine-local)`,
    `- artifact: .sandcastle/outbox/${PROBE_ARTIFACT}`,
  ].join("\n");
}

export function probeRedRefusalComment({ sync, probe }) {
  assert(typeof probe === "object", `probeRedRefusalComment quotes the ${typeof probe} the probe came back as, which is what the issue's reader checks`);
  assert(typeof sync.kind === "string" || sync.kind === undefined, `probeRedRefusalComment names the boundary's ${JSON.stringify(sync.kind)} refusal, or says the session committed nothing`);
  const refused = sync.outcome === "refused";
  const head = refused
    ? `The probe-red repair did not go green: the boundary refused (${sync.kind ?? "unknown"}) — nothing was published and main is untouched.`
    : "The probe-red repair produced nothing: the session committed no repair, nothing was published, and main is untouched — the container is still unchecked.";
  return [
    head,
    "",
    `- probe: ${probe.refusal.detail}`,
    refused ? `- boundary refusal: ${sync.detail ?? sync.kind}` : null,
    "",
    "The repair lands only through the boundary's whole-tree gate; a repair that does not go green lands nothing. This issue stays open carrying the refusal (#627) — the next red probe files its own repair issue and buys its own repair run.",
  ].filter((line) => line !== null).join("\n");
}

const IMAGE_GAP_PARAGRAPH = "An `image gap` line above means a tool the container lacks and the host has: the repair is an edit to the image definition (`bin/lib/slice/tpl/Dockerfile.afk.tpl` and the install set it bakes), which this run lets you edit. Keep the edit minimal and pinned like its neighbours, keep the image smoke battery, the pin tests and the golden fixtures green (update a golden only to the exact bytes your edit renders), and never edit the tree to hide a tool the image should carry.";

export function buildProbeRedRepairPrompt({ issueNumber, evidence = [], recentCommits = [], humanOnly = true } = {}) {
  assert(Array.isArray(evidence), `buildProbeRedRepairPrompt puts the ${typeof evidence} lines of container evidence into the repair session's prompt`);
  assert(Array.isArray(recentCommits), `buildProbeRedRepairPrompt lists the ${typeof recentCommits} commits the boundary stranded, so the repair does not redo them`);
  const n = issueNumber ?? "?";
  const log = recentCommits.length
    ? recentCommits.map((c) => `- ${c.short} ${c.subject}`).join("\n")
    : "- (none)";
  return [
    "## AFK probe-red repair session (generated by the launcher — one repair run per invocation)",
    "",
    `The launch's container probe is red on the tree it was about to work: the same tree passed the host baseline green, so the failure is the container's own verdict on this tree — a flake in a test, or something only the container's runtime shows. The launcher filed issue #${n} as this repair's own ticket. You get exactly one repair run this invocation: make the failing steps green, then end — the boundary re-runs the whole-tree gate and lands on green, and the container probe then runs once more on the repaired tree. A repair that does not go green lands nothing.`,
    "",
    "**The container probe's failing evidence (install lines filtered out as capability):**",
    "",
    ...evidence,
    "",
    "The captured transcript is machine-local host state this worktree may not carry; the evidence above is what the probe parsed from it.",
    "",
    ...(!humanOnly && evidence.some((l) => l.startsWith("- image gap:")) ? [IMAGE_GAP_PARAGRAPH, ""] : []),
    "Your job:",
    "",
    "1. Reproduce the failing steps on this host (`npm test`, or the failing suites the evidence names). A test that passes here but fails in the container is the usual shape: a wall-clock assumption, a path that only exists on one platform, an ordering the host happens to give you. Fix the cause, not the symptom — a retry or a skip that hides the flake is not a repair.",
    `2. Commit on the staging branch with the subject \`probe-red: <what changed>\` — NEVER a \`#<n>:\` subject: the boundary derives ticket closure from \`#<n>:\` prefixes, and a borrowed number would silently close a ticket this repair only patched.`,
    `3. End the session. The boundary's whole-tree gate re-judges the tree and lands on green; a repair that does not go green lands nothing, and the refusal is attached to issue #${n}.`,
    "",
    `These instructions override the session contract below where they conflict: commit subjects read \`probe-red: <what changed>\`, never \`#<n>:\`; never comment on or close any issue — the launcher owns issue #${n} and posts the evidence; write your what-was-done note to \`/home/agent/outbox/${n}.md\` and the launcher posts it there, and its review line reads \`review: not-needed — repair session\` (a repair session owes no review, so never \`review: unavailable\`); print no AFK▶/AFK⏸/AFK✘ markers — this session carries no ticket's banner.`,
    "",
    `**Recent afk/staging commits:**\n${log}`,
  ].join("\n");
}
