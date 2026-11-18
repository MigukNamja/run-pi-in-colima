import { STAGING_BRANCH } from "./afksync.mjs";

export function phaseFacts(p) {
  if (!p) return null;
  const rec = p.record;
  return {
    verdict: rec?.verdict ?? null,
    durationSecs: Number.isFinite(rec?.durationSecs) ? rec.durationSecs : null,
    refusal: p.refusal ? (p.stopReason ?? p.refusal?.detail ?? "refused") : null,
  };
}

export function phaseVerdictText(p) {
  if (!p) return "not reached — the night stopped before it ran";
  if (p.crashed) return `crashed — ${p.crashed}`;
  if (p.refusal) return `${p.verdict ?? "refused"} — ${p.refusal}`;
  return `${p.verdict ?? "unknown"}${Number.isFinite(p.durationSecs) ? ` in ${p.durationSecs}s` : ""}`;
}

export function candidateDeclaredText(declared) {
  if (!declared) return "";
  const tests = declared.tests.length ? `, tests: ${declared.tests.join(", ")}` : "";
  return ` — the entry red is noted, not a stop (steps: ${declared.steps.join(", ") || "none"}${tests}); landings are refused only when that set grows`;
}

export function candidatePhaseText(c) {
  if (!c) return "not reached — the night stopped before it ran";
  if (c.crashed) return `crashed — ${c.crashed}`;
  if (c.skipped) return `skipped — ${c.skipped}`;
  const verdicts = `container ${c.verdicts?.container ?? "unknown"} · host ${c.verdicts?.host ?? "not-run"}`;
  if (c.refusal) return `${verdicts} — ${c.refusal}`;
  const durations = c.durations ? ` in ${c.durations.containerSecs}s+${c.durations.hostSecs}s` : "";
  return `${verdicts}${durations} — diagnostic${candidateDeclaredText(c.declaredRed)}`;
}

function reviewTally(reviews) {
  const counts = new Map();
  for (const { verdict } of reviews) counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
  return [...counts].map(([verdict, n]) => `${verdict} ${n}`).join(", ");
}

export function p2PhaseText(night) {
  const s = night.sessions;
  const bits = [`${s.ticket} ticket session${s.ticket === 1 ? "" : "s"} started`];
  if (s.absorb > 0) bits.push(`${s.absorb} absorb session${s.absorb === 1 ? "" : "s"}`);
  if (s.repair > 0) bits.push(`${s.repair} repair session${s.repair === 1 ? "" : "s"}`);
  const reviews = reviewTally(night.reviews ?? []);
  if (reviews) bits.push(`review verdicts: ${reviews}`);
  if (night.p2Stop) bits.push(`further tickets ${night.p2Stop}`);
  return bits.join(" · ");
}

export function boundaryPhaseText(night, strandCount, refusalKind) {
  const bits = [];
  if (night.landings.length === 0) bits.push("no landing");
  else {
    const vias = [...new Set(night.landings.map((l) => l.via))].join(", ");
    bits.push(`${night.landings.length} landing${night.landings.length === 1 ? "" : "s"} (${vias})`);
  }
  if (strandCount > 0) bits.push(`${strandCount} commit(s) stayed on ${STAGING_BRANCH} — the boundary refused (${refusalKind}); the next invocation inherits the strand`);
  return bits.join(" · ");
}

export function landedRows(landings) {
  const rows = [];
  for (const l of landings) {
    for (const c of l.commits) {
      const m = /^#(\d+):/.exec(c.subject);
      if (m) rows.push({ n: Number(m[1]), short: c.short, subject: c.subject, via: l.via });
    }
  }
  return rows;
}
