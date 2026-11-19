import { CANDIDATE_ARTIFACT, CANDIDATE_RECORD } from "./afkq-constants.mjs";

export function candidateArtifactSkipLines(record, lines) {
  lines.push(`no candidate ran — ${record.skipped.why}`);
  lines.push("the launch phases already judged the tree the sessions share.");
  lines.push("");
}

export function candidateArtifactTreeLine(c) {
  return c.rebased
    ? `candidate tree: \`${c.tree}\` — afk/staging (${String(c.stagingTip).slice(0, 12)}) rebased onto main's tip (${String(c.mainTip).slice(0, 12)}); merge base ${String(c.mergeBase).slice(0, 12)}`
    : `candidate tree: \`${c.tree}\` — the afk/staging tip verbatim (main has not moved: merge base ${String(c.mergeBase).slice(0, 12)} is main's tip)`;
}

export function candidateArtifactHostWhy(record) {
  if (record.host.reused) return "the recorded whole-tree pass was still fresh for this exact tree (tested tree + both tips unchanged) — reused, 0 executions";
  if (record.host.verdict === "not-run") return `not-run — ${record.host.why}`;
  return `fresh run of the boundary's own whole-tree executor in ${record.durations.hostSecs}s`;
}

export function candidateArtifactDifferential(record, lines) {
  lines.push("## Differential — container@container-linux vs host@host-macos, per step");
  lines.push("");
  lines.push("| step | container | host | reading |");
  lines.push("|---|---|---|---|");
  for (const d of record.differential) lines.push(`| ${d.step} | ${d.container} | ${d.host} | ${d.bucket} |`);
  lines.push("");
}

export function candidateArtifactPreExisting(record, lines) {
  if (record.preExisting.length > 0) {
    lines.push("pre-existing failures (already failed in the launch baseline/probe — the launch's waivers own them; not addressed here):");
    for (const p of record.preExisting) lines.push(`- \`${p.step}\` (${p.bucket})`);
  } else {
    lines.push("pre-existing failures: none");
  }
  lines.push("");
}

export function candidateArtifactNewFailures(record, lines) {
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
  const consumed = record.waivers.consumed.length === 0 ? "none consumed" : record.waivers.consumed.map((w) => `\`${w.step}\` (#${w.ticket}, expires ${w.expiry})`).join(", ");
  const refused = record.waivers.refusals.length === 0 ? "" : ` — refusals: ${record.waivers.refusals.map((r) => `${r.step ?? `#${r.index}`} (${r.why})`).join("; ")}`;
  return `waivers: ${consumed}${refused}`;
}

export function candidateArtifactTail(record, lines) {
  lines.push(`whole-tree executions: ${record.budget.used} of ${record.budget.cap} budgeted for the night${record.budget.skipped.length > 0 ? ` — skipped by the budget: ${record.budget.skipped.join(", ")}` : ""}`);
  lines.push(candidateArtifactWaiverLine(record));
  lines.push(`launch baseline: \`${record.baseline.verdict}@host-macos\` — record \`${record.baseline.record}\``);
  lines.push(`launch probe: \`${record.probe.verdict}@container-linux\` — record \`${record.probe.record}\``);
  lines.push(`repair pending at run time: ${record.repairPending ? "yes — the startup boundary refused; this candidate's verdicts are diagnostic input for the repair session" : "no"}`);
  lines.push(`raw transcripts: ${record.container.logs.length > 0 ? record.container.logs.join(", ") : "(none kept)"}`);
  lines.push("");
}

export function candidateArtifact({ record }) {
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
  lines.push(`container run (system-full @container-linux): \`${record.verdicts.container}\` in ${record.durations.containerSecs}s — ${record.container.attempts.length} attempt${record.container.attempts.length === 1 ? "" : "s"}, bound ${record.container.boundSecs}s`);
  lines.push(`host run (system-full @host-macos): \`${record.verdicts.host}\`${record.host.reused ? " (pass reused)" : ""} — ${candidateArtifactHostWhy(record)}`);
  lines.push("");
  candidateArtifactDifferential(record, lines);
  candidateArtifactPreExisting(record, lines);
  candidateArtifactNewFailures(record, lines);
  candidateArtifactTail(record, lines);
  return lines.join("\n");
}

export function candidateRefusal({ failing, hostRefusal, sha, attempts, record }) {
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
