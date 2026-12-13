import assert from "node:assert/strict";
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
  assert(probeRecord === null || probeRecord === undefined || typeof probeRecord === "object", `collectWaivers reads the container probe's ${JSON.stringify(probeRecord)} for the waivers it consumed, and a record that is not a record holds no waiver list for the night report`);
  assert(candidateRecord === null || candidateRecord === undefined || typeof candidateRecord === "object", `collectWaivers reads the landing candidate's ${JSON.stringify(candidateRecord)} for the waivers it consumed, and a record that is not a record holds no waiver list for the night report`);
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
  assert(night !== null && typeof night === "object", `probeRepairText reads the probe-red repair and the declared-red set off the night to say what the night did after the container probe came back red, and ${JSON.stringify(night)} holds neither`);
  assert(night.declaredRed?.steps === undefined || Array.isArray(night.declaredRed.steps), `probeRepairText names the steps the night declared red inside the report line, and the night recorded ${JSON.stringify(night.declaredRed?.steps)} as the steps it declared red, which is not a list of steps`);
  const r = night.probeRepair;
  if (!r) return "";
  const declaredRed = night.declaredRed;
  const declared = declaredRed
    ? `; the repair did not turn the container green, so the night continued on a DECLARED RED container (steps: ${declaredRed.steps.join(", ") || "none"}${declaredRed.tests.length ? `, tests: ${declaredRed.tests.join(", ")}` : ""}) — every landing that adds a failure beyond that set was refused`
    : "";
  return ` — after a probe-red repair (first verdict ${r.firstVerdict}: ${r.firstFailure}; repair issue #${r.issueNumber}, the re-probe on the repaired tree is the verdict above${declared})`;
}

export function reportDeadline(night) {
  assert(night !== null && typeof night === "object", `reportDeadline reads the night's deadline off ${JSON.stringify(night)}, and a night that is not a record prints no deadline at all`);
  assert(night.deadlineMinutes === null || night.deadlineMinutes === undefined || Number.isFinite(night.deadlineMinutes), `reportDeadline prints the minutes AFK_MAX_MINUTES allowed the night, read off ${JSON.stringify(night.deadlineMinutes)}, and minutes that are neither absent nor a number would print a budget the reader cannot act on`);
  return night.deadlineMinutes > 0
    ? `deadline: ${night.deadlineMinutes} min (AFK_MAX_MINUTES)`
    : "deadline: none (AFK_MAX_MINUTES=0 — the budget is disabled)";
}

export function reportFloor(night) {
  assert(night !== null && typeof night === "object", `reportFloor prints the whole-tree floor the night measured, and ${JSON.stringify(night)} holds no floor to read`);
  assert(night.floor?.secs === undefined || Number.isFinite(night.floor.secs), `reportFloor prints ${JSON.stringify(night.floor?.secs)} as the seconds the whole-tree measurement took, and a floor whose secs is not a number would print a duration the human cannot add up`);
  if (!night.floor) return ["floor: not computed — the night stopped before the phases that measure it"];
  return [`floor: ${night.floor.secs}s = ${night.floor.arithmetic}`, `whole-tree measurement: ${night.floor.measurement}`];
}

export function reportPhaseLines(night, strandCount, refusalKind) {
  assert(night !== null && typeof night === "object", `reportPhaseLines prints the verdict of every phase the night recorded, and ${JSON.stringify(night)} holds no phase verdict to read`);
  assert(Number.isSafeInteger(strandCount) && strandCount >= 0, `reportPhaseLines hands boundaryPhaseText ${JSON.stringify(strandCount)} commits left on the staging branch when the boundary refused, and a count that is not a whole number would report a strand the human cannot find`);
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
  assert(Array.isArray(landings), `reportLandingRows lists the tickets the night landed, and ${JSON.stringify(landings)} is not the list of landings the night recorded`);
  assert(landings.every((l) => l !== null && typeof l === "object" && Array.isArray(l.commits)), `reportLandingRows reads the commits of every landing to find the tickets it names, and a landing whose commits are not a list has no ticket to print`);
  const rows = landedRows(landings);
  if (rows.length === 0) return ["none"];
  return rows.map((r) => `- #${r.n} \`${r.short}\` ${r.subject}${r.via && r.via !== "ff" ? ` — landed via ${r.via}` : ""}`);
}

export function imagePathLines(night) {
  assert(Array.isArray(night.landings), `imagePathLines reads the image paths of every landing the night made, and ${JSON.stringify(night.landings)} is not the list of landings the night recorded`);
  assert(night.humanOnly === undefined || typeof night.humanOnly === "boolean", `imagePathLines returns nothing while the human-only lock is on, which it reads off ${JSON.stringify(night.humanOnly)}, and a flag that is neither absent nor a boolean would list host paths a locked night never touched`);
  if (night.humanOnly === true) return [];
  const paths = [...new Set(night.landings.flatMap((l) => l.imagePaths ?? []))].sort();
  if (paths.length === 0) return [];
  return ["## Image paths changed (human-only lock off)", "", "A landed edit triggers an automatic host docker build as root at the next launch.", ...paths.map((p) => `- \`${p}\``), ""];
}

export function reportDifferential(probeRecord) {
  assert(probeRecord === null || probeRecord === undefined || typeof probeRecord === "object", `reportDifferential reads the container probe's ${JSON.stringify(probeRecord)} for the host-against-container differential, and a record that is not a record has no differential to print`);
  const diff = probeRecord?.differential ?? null;
  assert(diff === null || Array.isArray(diff), `reportDifferential prints one row per step the executor ran on both runtimes, and the probe recorded ${JSON.stringify(diff)} as its differential, which is not a list of steps`);
  if (diff === null) return ["not captured — the container probe never ran"];
  if (diff.length === 0) return ["none — every step the executor ran matched across the two runtimes"];
  return [
    "| step | host | container | reading |",
    "|---|---|---|---|",
    ...diff.map((d) => `| ${d.step} | ${d.host} | ${d.container} | ${d.bucket} |`),
  ];
}

export function reportWaiverLines(probeRecord, candidateRecord, landings = []) {
  assert(typeof landings === "object", `reportWaiverLines reads the shell each landing waived the human-only lock for, and ${JSON.stringify(landings)} is neither the list of landings nor nothing at all`);
  assert(probeRecord === null || probeRecord === undefined || typeof probeRecord === "object", `reportWaiverLines reads ${JSON.stringify(probeRecord)} for the waivers the container probe consumed, and a record that is not a record holds none`);
  const waivers = collectWaivers(probeRecord, candidateRecord);
  const shell = [...new Set(landings.flatMap((l) => l.waivedShell ?? []))].sort();
  if (waivers.length === 0 && shell.length === 0) return ["none"];
  return [...shell.map((f) => `- \`${f}\` (untraceable) — shell outside bin/ landed with no coverage measurement; the human-only lock was off`), ...waivers.map((w) => `- \`${w.step}\` (${w.outcome}) — ${w.reason} (#${w.ticket}, expires ${w.expiry})`)];
}

export function reportStopLines({ summary, strandCount, stopReason }) {
  assert(summary !== null && typeof summary === "object", `reportStopLines prints the night's own tally — landed, skipped, absorbed and failed — off ${JSON.stringify(summary)}, and a summary that is not a record prints every count as nothing`);
  assert(typeof stopReason === "string" && stopReason.length > 0, `reportStopLines prints ${JSON.stringify(stopReason)} as the reason the night stopped, and a stop with no reason would leave the human a report that never says what ended it`);
  const stranded = strandCount > 0 ? ` · ${strandCount} commit(s) stranded on ${STAGING_BRANCH}` : "";
  return [
    `${summary.landed} landed · ${summary.skipped} skipped · ${summary.absorbed} absorbed · ${summary.failed} failed${summary.escalated > 0 ? ` · ${summary.escalated} escalated to ready-for-human` : ""}${stranded}`,
    `stop: ${stopReason}`,
  ];
}

export function nightReport({ night, stopReason, summary, strandCount, refusalKind, now, root }) {
  assert(typeof root === "string" && root.length > 0, `nightReport reads the soft-limit base and tonight's parked tickets out of the repository at root, and a root of ${JSON.stringify(root)} would leave both sections out of the report`);
  assert(typeof now === "function", `nightReport stamps the report's end time by calling now(), and a clock that is not a function would stamp the night's report with nothing`);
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
  assert(typeof root === "string" && root.length > 0, `writeNightReport puts night.md under root's own outbox, and a root of ${JSON.stringify(root)} would write the night's report somewhere the repository it reports on is not`);
  assert(typeof errOut?.write === "function", `writeNightReport reports a report it could not write by writing to errOut, and errOut arrived as ${typeof errOut}, so a night would end with no report and no word about it`);
  try {
    mkdirSync(join(root, ".sandcastle", "outbox"), { recursive: true });
    writeFileSync(join(root, ".sandcastle", "outbox", NIGHT_REPORT), nightReport({ night, stopReason, summary, strandCount, refusalKind, now, root }));
  } catch (e) {
    errOut.write(`AFK queue: writing the night report failed (${e?.message ?? e}) — the summary line and the phase records remain.\n`);
  }
}
