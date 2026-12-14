import assert from "node:assert/strict";
import { CANDIDATE_ARTIFACT, CANDIDATE_RECORD } from "./afkq-constants.mjs";

export function candidateArtifactSkipLines(record, lines) {
  assert(typeof record.skipped === "object", `candidateArtifactSkipLines says why no candidate ran: ${JSON.stringify(record.skipped.why)}`);
  assert(Array.isArray(lines), `candidateArtifactSkipLines appends its lines to the ${typeof lines} the artifact is being built in`);
  lines.push(`no candidate ran — ${record.skipped.why}`);
  lines.push("the launch phases already judged the tree the sessions share.");
  lines.push("");
}

export function candidateArtifactTreeLine(c) {
  assert(typeof c === "object", `candidateArtifactTreeLine describes the ${typeof c} tree the candidate's verdicts were measured on`);
  assert(typeof c.tree === "string", `candidateArtifactTreeLine names the candidate tree ${JSON.stringify(c.tree)}`);
  return c.rebased
    ? `candidate tree: \`${c.tree}\` — afk/staging (${String(c.stagingTip).slice(0, 12)}) rebased onto main's tip (${String(c.mainTip).slice(0, 12)}); merge base ${String(c.mergeBase).slice(0, 12)}`
    : `candidate tree: \`${c.tree}\` — the afk/staging tip verbatim (main has not moved: merge base ${String(c.mergeBase).slice(0, 12)} is main's tip)`;
}

export function candidateArtifactHostWhy(record) {
  assert(typeof record.host === "object", `candidateArtifactHostWhy reads the host run as ${typeof record.host} to say whether it ran at all`);
  assert(typeof record.host.verdict === "string", `candidateArtifactHostWhy reports the host run's ${JSON.stringify(record.host.verdict)} verdict`);
  if (record.host.reused) return "the recorded whole-tree pass was still fresh for this exact tree (tested tree + both tips unchanged) — reused, 0 executions";
  if (record.host.verdict === "not-run") return `not-run — ${record.host.why}`;
  return `fresh run of the boundary's own whole-tree executor in ${record.durations.hostSecs}s`;
}

export function candidateArtifactDifferential(record, lines) {
  assert(Array.isArray(record.differential), `candidateArtifactDifferential tabulates the ${typeof record.differential} the container and host runs were compared step by step`);
  assert(Array.isArray(lines), `candidateArtifactDifferential appends its table to the ${typeof lines} the artifact is being built in`);
  lines.push("## Differential — container@container-linux vs host@host-macos, per step");
  lines.push("");
  lines.push("| step | container | host | reading |");
  lines.push("|---|---|---|---|");
  for (const d of record.differential) lines.push(`| ${d.step} | ${d.container} | ${d.host} | ${d.bucket} |`);
  lines.push("");
}

export function candidateArtifactPreExisting(record, lines) {
  assert(Array.isArray(record.preExisting), `candidateArtifactPreExisting separates the ${typeof record.preExisting} failures the launch already owned from the ones this candidate introduced`);
  assert(Array.isArray(lines), `candidateArtifactPreExisting appends to the ${typeof lines} the artifact is being built in`);
  if (record.preExisting.length > 0) {
    lines.push("pre-existing failures (already failed in the launch baseline/probe — the launch's waivers own them; not addressed here):");
    for (const p of record.preExisting) lines.push(`- \`${p.step}\` (${p.bucket})`);
  } else {
    lines.push("pre-existing failures: none");
  }
  lines.push("");
}

export function candidateArtifactNewFailures(record, lines) {
  assert(Array.isArray(record.failing), `candidateArtifactNewFailures lists the ${typeof record.failing} the candidate introduced, which the launch's baseline and probe did not already own`);
  assert(typeof record.verdicts === "object", `candidateArtifactNewFailures says so against the ${JSON.stringify(record.verdicts.container)} container verdict`);
  if (record.failing.length > 0) {
    lines.push(`new failures (absent from the launch baseline and probe): ${record.failing.map((f) => `${f.step} (${f.bucket})`).join(", ")}`);
  } else if (record.verdicts.container === "unknown") {
    lines.push("container unverified — the container run produced no verdict, so no container-side claim is made; the host run and the boundary stay the authority");
  } else {
    lines.push("new failures: none");
  }
  lines.push("");
}

export function candidateArtifactWaiverLine(record) {
  assert(Array.isArray(record.waivers.consumed), `candidateArtifactWaiverLine reports the ${typeof record.waivers.consumed} waivers the candidate spent`);
  assert(Array.isArray(record.waivers.refusals), `candidateArtifactWaiverLine reports the ${typeof record.waivers.refusals} the waiver file refused`);
  const waivers = record.waivers;
  const consumed = waivers.consumed.length === 0 ? "none consumed" : waivers.consumed.map((w) => `\`${w.step}\` (#${w.ticket}, expires ${w.expiry})`).join(", ");
  const refused = waivers.refusals.length === 0 ? "" : ` — refusals: ${waivers.refusals.map((r) => `${r.step ?? `#${r.index}`} (${r.why})`).join("; ")}`;
  return `waivers: ${consumed}${refused}`;
}

export function candidateArtifactTail(record, lines) {
  assert(typeof record.budget === "object", `candidateArtifactTail reports the candidate's whole-tree executions against the ${JSON.stringify(record.budget?.cap)} the night budgeted`);
  assert(Array.isArray(record.container.logs), `candidateArtifactTail points at the ${typeof record.container.logs} raw transcripts the run kept`);
  const budget = record.budget;
  lines.push(`whole-tree executions: ${budget.used} of ${budget.cap} budgeted for the night${budget.skipped.length > 0 ? ` — skipped by the budget: ${budget.skipped.join(", ")}` : ""}`);
  lines.push(candidateArtifactWaiverLine(record));
  lines.push(`launch baseline: \`${record.baseline.verdict}@host-macos\` — record \`${record.baseline.record}\``);
  lines.push(`launch probe: \`${record.probe.verdict}@container-linux\` — record \`${record.probe.record}\``);
  lines.push(`repair pending at run time: ${record.repairPending ? "yes — the startup boundary refused; this candidate's verdicts are diagnostic input for the repair session" : "no"}`);
  const container = record.container;
  lines.push(`raw transcripts: ${container.logs.length > 0 ? container.logs.join(", ") : "(none kept)"}`);
  lines.push("");
}

export function candidateArtifact({ record }) {
  assert(typeof record === "object", `candidateArtifact renders the ${typeof record} the candidate's run came back as into the markdown the outbox carries`);
  assert(record.mode === "diagnostic", `candidateArtifact rendered a ${JSON.stringify(record.mode)} candidate record, and the artifact it writes is diagnostic input the boundary never authorizes on`);
  const lines = [];
  lines.push(`# AFK landing-candidate verification — ${String(record.candidate?.sha ?? "none").slice(0, 12)}`);
  lines.push("");
  lines.push("mode: `diagnostic` — the candidate run predicts, never authorizes; the boundary's own whole-tree pass stays the authority.");
  lines.push("");
  if (record.skipped) {
    candidateArtifactSkipLines(record, lines);
    return lines.join("\n");
  }
  lines.push(candidateArtifactTreeLine(record.candidate));
  const container = record.container;
  lines.push(`container run (system-full @container-linux): \`${record.verdicts.container}\` in ${record.durations.containerSecs}s — ${container.attempts.length} attempt${container.attempts.length === 1 ? "" : "s"}, bound ${container.boundSecs}s`);
  lines.push(`host run (system-full @host-macos): \`${record.verdicts.host}\`${record.host.reused ? " (pass reused)" : ""} — ${candidateArtifactHostWhy(record)}`);
  lines.push("");
  candidateArtifactDifferential(record, lines);
  candidateArtifactPreExisting(record, lines);
  candidateArtifactNewFailures(record, lines);
  candidateArtifactTail(record, lines);
  return lines.join("\n");
}

export function candidateRefusal({ failing, hostRefusal, sha, attempts, record }) {
  assert(Array.isArray(failing), `candidateRefusal names the ${typeof failing} the candidate failed on, which is what stops the night`);
  assert(typeof sha === "string", `candidateRefusal refuses at ${JSON.stringify(String(sha).slice(0, 12))}, the tree the candidate ran on`);
  const detail = `${failing.map((f) => `${f.step} (${f.bucket})`).join(", ") || "suite"} — container ${record.verdicts.container}, host ${record.verdicts.host}; captured output: ${attempts.at(-1)?.log ?? "(none)"}; record: .sandcastle/${CANDIDATE_RECORD}; artifact: .sandcastle/outbox/${CANDIDATE_ARTIFACT}`;
  return {
    refusal: {
      kind: hostRefusal?.kind ?? "suite",
      ...(hostRefusal?.repair ? { repair: hostRefusal.repair } : {}),
      ...(hostRefusal?.reds ? { reds: hostRefusal.reds } : {}),
      detail: `landing candidate red at ${String(sha).slice(0, 12)}: ${detail}`,
    },
    stopReason: `landing candidate red — no ticket session starts until the repair path has run`,
  };
}
