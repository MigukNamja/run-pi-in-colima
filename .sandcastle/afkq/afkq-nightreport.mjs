import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STAGING_BRANCH } from "../afksync.mjs";
import { parkedReportLines } from "../afkparkflow.mjs";
import { watchdogReportSection } from "../watchdogcapture.mjs";
import { softLimitReportLines } from "./afkq-softlimit.mjs";
import { candidateRecord } from "./afkq-candidaterecord.mjs";
import { probeRecord } from "./afkq-containerprobe.mjs";
import { humanOnlyLine } from "./afkq-settings.mjs";
import { boundaryPhaseText, candidatePhaseText, landedRows, p2PhaseText, phaseVerdictText, reviewTallyLines } from "./afkq-reporttext.mjs";

export const NIGHT_REPORT = "night.md";

export function collectWaivers(probeRecord, candidateRecord) {
  const rows = [];
  const seen = new Set();
  for (const rec of [probeRecord, candidateRecord]) {
    for (const w of rec?.waivers?.consumed ?? []) {
      const key = `${w.step}|${w.ticket}|${w.expiry}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(w);
    }
  }
  return rows;
}

export function probeRepairText(night) {
  const r = night.probeRepair;
  if (!r) return "";
  const declared = night.declaredRed
    ? `; the repair did not turn the container green, so the night continued on a DECLARED RED container (steps: ${night.declaredRed.steps.join(", ") || "none"}${night.declaredRed.tests.length ? `, tests: ${night.declaredRed.tests.join(", ")}` : ""}) — every landing that adds a failure beyond that set was refused`
    : "";
  return ` — after a probe-red repair (first verdict ${r.firstVerdict}: ${r.firstFailure}; repair issue #${r.issueNumber}, the re-probe on the repaired tree is the verdict above${declared})`;
}

export function reportDeadline(night) {
  return night.deadlineMinutes > 0
    ? `deadline: ${night.deadlineMinutes} min (AFK_MAX_MINUTES)`
    : "deadline: none (AFK_MAX_MINUTES=0 — the budget is disabled)";
}

export function reportFloor(night) {
  if (!night.floor) return ["floor: not computed — the night stopped before the phases that measure it"];
  return [`floor: ${night.floor.secs}s = ${night.floor.arithmetic}`, `whole-tree measurement: ${night.floor.measurement}`];
}

export function reportPhaseLines(night, strandCount, refusalKind) {
  return [
    `- P0 host baseline: ${phaseVerdictText(night.baseline)}`,
    `- P1 container probe: ${phaseVerdictText(night.probe)}${probeRepairText(night)}`,
    `- landing candidate (diagnostic): ${candidatePhaseText(night.candidate)}`,
    `- P2 sessions: ${p2PhaseText(night)}`,
    ...reviewTallyLines(night),
    `- P3/P4 boundary: ${boundaryPhaseText(night, strandCount, refusalKind)}`,
  ];
}

export function reportLandingRows(landings) {
  const rows = landedRows(landings);
  if (rows.length === 0) return ["none"];
  return rows.map((r) => `- #${r.n} \`${r.short}\` ${r.subject}${r.via && r.via !== "ff" ? ` — landed via ${r.via}` : ""}`);
}

export function imagePathLines(night) {
  if (night.humanOnly === true) return [];
  const paths = [...new Set(night.landings.flatMap((l) => l.imagePaths ?? []))].sort();
  if (paths.length === 0) return [];
  return ["## Image paths changed (human-only lock off)", "", "A landed edit triggers an automatic host docker build as root at the next launch.", ...paths.map((p) => `- \`${p}\``), ""];
}

export function reportDifferential(probeRecord) {
  const diff = probeRecord?.differential ?? null;
  if (diff === null) return ["not captured — the container probe never ran"];
  if (diff.length === 0) return ["none — every step the executor ran matched across the two runtimes"];
  return [
    "| step | host | container | reading |",
    "|---|---|---|---|",
    ...diff.map((d) => `| ${d.step} | ${d.host} | ${d.container} | ${d.bucket} |`),
  ];
}

export function reportWaiverLines(probeRecord, candidateRecord, landings = []) {
  const waivers = collectWaivers(probeRecord, candidateRecord);
  const shell = [...new Set(landings.flatMap((l) => l.waivedShell ?? []))].sort();
  if (waivers.length === 0 && shell.length === 0) return ["none"];
  return [...shell.map((f) => `- \`${f}\` (untraceable) — shell outside bin/ landed with no coverage measurement; the human-only lock was off`), ...waivers.map((w) => `- \`${w.step}\` (${w.outcome}) — ${w.reason} (#${w.ticket}, expires ${w.expiry})`)];
}

export function reportStopLines({ summary, strandCount, stopReason }) {
  const stranded = strandCount > 0 ? ` · ${strandCount} commit(s) stranded on ${STAGING_BRANCH}` : "";
  return [
    `${summary.landed} landed · ${summary.skipped} skipped · ${summary.absorbed} absorbed · ${summary.failed} failed${summary.escalated > 0 ? ` · ${summary.escalated} escalated to ready-for-human` : ""}${stranded}`,
    `stop: ${stopReason}`,
  ];
}

export function nightReport({ night, stopReason, summary, strandCount, refusalKind, now, root }) {
  return [
    "# AFK night report",
    "",
    `started: ${night.startedAt} · ended: ${new Date(now()).toISOString()}`,
    reportDeadline(night),
    humanOnlyLine(night.humanOnly === true),
    ...reportFloor(night),
    "",
    "## Phases",
    "",
    ...reportPhaseLines(night, strandCount, refusalKind),
    "",
    "## Tickets landed",
    "",
    ...reportLandingRows(night.landings),
    "",
    ...softLimitReportLines({ root, night }),
    ...watchdogReportSection(night),
    ...imagePathLines(night),
    "## Differential — host@host-macos vs container@container-linux, per step",
    "",
    ...reportDifferential(night.probeRecord),
    "",
    "## Waivers applied",
    "",
    ...reportWaiverLines(night.probeRecord, night.candidateRecord, night.landings),
    "",
    "## Parked tickets",
    "",
    ...parkedReportLines({ root, tonight: night.parkedTonight }),
    "",
    "## Stop",
    "",
    ...reportStopLines({ summary, strandCount, stopReason }),
    "",
  ].join("\n");
}

export function writeNightReport({ root, night, stopReason, summary, strandCount, refusalKind, now, errOut }) {
  try {
    mkdirSync(join(root, ".sandcastle", "outbox"), { recursive: true });
    writeFileSync(join(root, ".sandcastle", "outbox", NIGHT_REPORT), nightReport({ night, stopReason, summary, strandCount, refusalKind, now, root }));
  } catch (e) {
    errOut.write(`AFK queue: writing the night report failed (${e?.message ?? e}) — the summary line and the phase records remain.\n`);
  }
}
