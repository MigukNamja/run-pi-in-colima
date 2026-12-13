import assert from "node:assert/strict";
import { STAGING_BRANCH } from "../afksync.mjs";

export function phaseFacts(p) {
  assert(p === undefined || p === null || typeof p === "object", `phaseFacts copies a phase's own record into the night's report, and the report prints that phase's line off what it returns, so a phase that is not one would put a line in the report for a phase that never ran`);
  if (!p) return null;
  const rec = p.record;
  assert(!Number.isFinite(rec?.durationSecs) || rec.durationSecs >= 0, `the report prints a phase's duration as ${rec?.durationSecs}s, and a phase that recorded ${rec?.durationSecs} seconds would print a phase that took negative time`);
  return {
    verdict: rec?.verdict ?? null,
    durationSecs: Number.isFinite(rec?.durationSecs) ? rec.durationSecs : null,
    refusal: p.refusal ? (p.stopReason ?? p.refusal?.detail ?? "refused") : null,
  };
}

export function phaseVerdictText(p) {
  assert(p === undefined || p === null || typeof p === "object", `phaseVerdictText writes one line per phase of the night's report, and a phase that is not one would print a verdict line for a phase the night never reached`);
  assert(!Number.isFinite(p?.durationSecs) || p.durationSecs >= 0, `the line prints how long the phase took as ${p?.durationSecs}s, and a phase that recorded ${p?.durationSecs} seconds would print a phase that took negative time`);
  if (!p) return "not reached — the night stopped before it ran";
  if (p.crashed) return `crashed — ${p.crashed}`;
  if (p.refusal) return `${p.verdict ?? "refused"} — ${p.refusal}`;
  return `${p.verdict ?? "unknown"}${Number.isFinite(p.durationSecs) ? ` in ${p.durationSecs}s` : ""}`;
}

export function candidateDeclaredText(declared) {
  assert(declared === undefined || declared === null || Array.isArray(declared.steps), `the report lists the steps the entry red was noted for so a landing is refused only when that set grows, and the note carries ${typeof declared?.steps} for those steps`);
  assert(declared === undefined || declared === null || Array.isArray(declared.tests), `the note names the tests the entry red covers, and one carrying ${typeof declared?.tests} would break the report over a red it had already declared`);
  if (!declared) return "";
  const tests = declared.tests.length ? `, tests: ${declared.tests.join(", ")}` : "";
  return ` — the entry red is noted, not a stop (steps: ${declared.steps.join(", ") || "none"}${tests}); landings are refused only when that set grows`;
}

export function candidatePhaseText(c) {
  if (!c) return "not reached — the night stopped before it ran";
  assert(typeof c === "object", `the candidate phase is one line of the night's report, and a candidate that is not one would print a diagnostic line for a candidate that never ran`);
  if (c.crashed) return `crashed — ${c.crashed}`;
  if (c.skipped) return `skipped — ${c.skipped}`;
  const verdicts = `container ${c.verdicts?.container ?? "unknown"} · host ${c.verdicts?.host ?? "not-run"}`;
  if (c.refusal) return `${verdicts} — ${c.refusal}`;
  const durations = c.durations ? ` in ${c.durations.containerSecs}s+${c.durations.hostSecs}s` : "";
  assert([c.durations?.containerSecs, c.durations?.hostSecs].every((n) => n === undefined || Number.isFinite(n) && n >= 0), `the candidate line prints the container and host runs side by side in seconds, and durations carrying ${JSON.stringify(c.durations)} would print a candidate run in no seconds at all`);
  return `${verdicts}${durations} — diagnostic${candidateDeclaredText(c.declaredRed)}`;
}

export function reviewTallyLines(night) {
  const counts = new Map();
  for (const { verdict } of night.reviews ?? []) counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
  assert(counts.size === 0 || [...counts.values()].reduce((a, b) => a + b, 0) === (night.reviews?.length ?? 0), `the report tallies one review verdict per review the night ran, and ${[...counts.values()].reduce((a, b) => a + b, 0)} tallied over ${night.reviews?.length ?? 0} reviews would print a tally that is not the night's review record`);
  assert([...counts.values()].every((n) => Number.isInteger(n) && n > 0), `the tally prints one count per verdict the night saw, and a verdict counted ${JSON.stringify([...counts.values()].find((n) => !Number.isInteger(n) || n <= 0))} would print a verdict no review produced`);
  if (counts.size === 0) return [];
  return [`- review verdicts: ${[...counts].map(([verdict, n]) => `${verdict} ${n}`).join(", ")}`];
}

export function p2PhaseText(night) {
  assert([night.sessions.ticket, night.sessions.absorb, night.sessions.repair].every((n) => n === null || n === undefined || Number.isInteger(n)), `the report counts the ticket, absorb and repair sessions the night ran, and ${JSON.stringify([night.sessions.ticket, night.sessions.absorb, night.sessions.repair])} would count sessions the night did not run`);
  assert(!night.p2Stop || typeof night.p2Stop === "string", `the report says why the night stopped starting further tickets (${JSON.stringify(night.p2Stop)}), and a stop reason that is not text would end that sentence mid-word`);
  const s = night.sessions;
  const bits = [`${s.ticket} ticket session${s.ticket === 1 ? "" : "s"} started`];
  if (s.absorb > 0) bits.push(`${s.absorb} absorb session${s.absorb === 1 ? "" : "s"}`);
  if (s.repair > 0) bits.push(`${s.repair} repair session${s.repair === 1 ? "" : "s"}`);
  if (night.p2Stop) bits.push(`further tickets ${night.p2Stop}`);
  return bits.join(" · ");
}

export function boundaryPhaseText(night, strandCount, refusalKind) {
  assert(Array.isArray(night.landings), `the boundary line reports what the night landed, and the night carrying ${typeof night.landings} there would break the report at the last phase instead of saying what landed`);
  assert(Number.isInteger(strandCount) && strandCount >= 0, `the boundary line says how many commits stayed on ${STAGING_BRANCH} for the next invocation to inherit, and ${JSON.stringify(strandCount)} would say the strand is there without counting it`);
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
  assert(Array.isArray(landings), `the report's landing rows come from the landings the night made, and the night carrying ${typeof landings} there would print a landing section for landings that never happened`);
  const rows = [];
  for (const l of landings) {
    for (const c of l.commits) {
      const m = /^#(\d+):/.exec(c.subject);
      if (m) rows.push({ n: Number(m[1]), short: c.short, subject: c.subject, via: l.via });
    }
  }
  assert(rows.every((r) => Number.isInteger(r.n) && r.n > 0), `every landing row is printed under the ticket number its subject claims, and a row keyed by ${JSON.stringify(rows.map((r) => r.n).find((n) => !Number.isInteger(n) || n <= 0))} would file a landing under no ticket`);
  return rows;
}
