import assert from "node:assert/strict";
import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";
import { bounded } from "./watchdogproc.mjs";

const NOTE_CALL_ARGS_MAX = 160;
const MAX_TREE_ROWS = 8;

export function scrubSecrets(raw) {
  assert(raw === null || raw === undefined || typeof raw === "string" || typeof raw === "number" || typeof raw === "bigint", `scrubSecrets scrubs ${typeof raw} before it reaches the ticket comment, and the replacements below run on a String, so a value that is not text would be scrubbed in its own string form rather than reported as unreadable`);
  assert(typeof raw !== "object", `scrubSecrets scrubs ${JSON.stringify(raw)}, which treeRows and fileRows hand it as a command line or a path, and an object would be scrubbed as "[object Object]" and file nothing a reader can place`);
  return String(raw ?? "")
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, "[redacted]")
    .replace(/((?:--?)?(?:token|password|secret|api[-_]?key)[= ])\S+/gi, "$1[redacted]");
}

function treeRows(snapshot) {
  assert(snapshot === null || snapshot === undefined || snapshot.processes === undefined || Array.isArray(snapshot.processes), `treeRows prints ${JSON.stringify(snapshot?.processes)} as the process tree the session held, and the rows below slice and map over it, so a field that is not a list would throw before a single row is written`);
  if (!snapshot?.processes?.length) return ["- process tree: not observed"];
  return [
    "- process tree (pid / ppid / role / state / cpu delta / bytes written):",
    ...snapshot.processes.slice(0, MAX_TREE_ROWS).map((p) => {
      assert(typeof p?.pid === "number" && typeof p?.role === "string", `treeRows prints a row for ${JSON.stringify(p)}, and the line names that process's pid and role to a human reading the comment to see what the session was doing`);
      const cpu = p.cpuMsDelta == null ? "?" : `${p.cpuMsDelta}ms`;
      const bytes = p.writeBytesDelta == null ? "?" : `${p.writeBytesDelta}B`;
      return `  - ${p.pid} / ${p.ppid} / ${p.role} / ${p.state} / ${cpu} / ${bytes} — \`${bounded(scrubSecrets(p.cmd), 180)}\``;
    }),
    snapshot.processes.length > MAX_TREE_ROWS ? `  - … ${snapshot.processes.length - MAX_TREE_ROWS} more processes in the artifact` : null,
  ].filter((line) => line !== null);
}

function fileRows(snapshot) {
  const fdFiles = snapshot?.fdFiles;
  const newestFiles = snapshot?.newestFiles;
  assert(fdFiles === undefined || Array.isArray(fdFiles), `fileRows opens the file list the session held open, ${JSON.stringify(fdFiles)}, by spreading it, and a list that is not iterable would throw in the spread rather than in the note`);
  assert(newestFiles === undefined || Array.isArray(newestFiles), `fileRows spreads the newest files the tree carried, ${JSON.stringify(newestFiles)}, alongside the descriptors the session held open`);
  const files = [...(fdFiles ?? []), ...(newestFiles ?? [])];
  if (files.length === 0) return [];
  const seen = new Set();
  const rows = [];
  for (const f of files) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    rows.push(`  - \`${scrubSecrets(f.path)}\` (${f.size}B, modified ${new Date(f.mtimeMs).toISOString()})`);
    if (rows.length >= 3) break;
  }
  return ["- recently modified files it held or the tree carried:", ...rows];
}

export function watchdogNote({ evidence, artifactRel = null }) {
  assert(typeof evidence === "object" && evidence !== null, `watchdogNote writes the note for ${JSON.stringify(evidence)} into the session's outbox file, and every line below reads a field of that record`);
  assert(Number.isSafeInteger(Number(evidence.ticket)) || evidence.ticket == null, `watchdogNote heads the note with ticket ${JSON.stringify(evidence.ticket)}, and a ticket that is not a number would name a ticket page no one can find`);
  const call = evidence.lastToolCall
    ? `\`${evidence.lastToolCall.name}(${bounded(scrubSecrets(evidence.lastToolCall.args), NOTE_CALL_ARGS_MAX)})\``
    : "none observed";
  const idle = evidence.idleSecs == null ? "no stream line was observed" : `${evidence.idleSecs}s after the last stream line, or since the iteration began when no line arrived`;
  const floor = evidence.floor
    ? `measured whole-tree run ${evidence.floor.wholeTreeSecs}s; boundary floor ${evidence.floor.secs}s (${evidence.floor.arithmetic}) — context, not a timeout recommendation`
    : "the boundary floor was not computed";
  return [
    `## Watchdog capture — the session went silent (#${evidence.ticket ?? "no ticket"})`,
    "",
    `The runner rejected this session after ${evidence.idleTimeoutSecs}s with no line from its stream (${idle}). This is an observation of the silence, not proof the session was idle or that a command was healthy.`,
    "",
    `- last tool call started: ${call}`,
    `- capture artifact: ${artifactRel ? `\`${artifactRel}\`` : "not written — the artifact path could not be created"}`,
    `- reading: ${evidence.reading} — the capture records the process tree at the rejection boundary; CPU/write deltas are a 1.2s observation`,
    `- timing provenance: the stream-line clock is the same \`onLine\` reset the runner's watchdog uses; capture closed at ${evidence.closedAt}`,
    `- floor context: ${floor}`,
    ...treeRows(evidence.processTree),
    ...fileRows(evidence.processTree),
    evidence.sampleError ? `- sample error: ${bounded(scrubSecrets(evidence.sampleError), 240)}` : null,
    "",
    "The full JSON artifact (including tool arguments and file tails) is machine-local under `.sandcastle/logs/`; this comment is the durable copy.",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function appendWatchdogNote({ outboxDir, evidence, artifactRel = null }) {
  if (evidence?.ticket == null) return null;
  assert(Number.isSafeInteger(Number(evidence.ticket)), `appendWatchdogNote files the capture as ${JSON.stringify(evidence.ticket)}.md, and the ticket is the whole file name, so a ticket that is not a number would name a file no ticket page reads`);
  assert(typeof outboxDir === "string" && outboxDir.length > 0, `appendWatchdogNote opens ${JSON.stringify(outboxDir)} for the outbox note it appends to, and an empty directory would write the capture next to the sampler instead of into the session's note`);
  const path = join(outboxDir, `${evidence.ticket}.md`);
  const fd = openSync(path, "a+");
  try {
    const size = fstatSync(fd).size;
    const last = Buffer.alloc(1);
    if (size) readSync(fd, last, 0, 1, size - 1);
    const note = `${watchdogNote({ evidence, artifactRel })}\n`;
    writeSync(fd, `${!size ? "" : last[0] === 10 ? "\n" : "\n\n"}${note}`);
  } finally {
    closeSync(fd);
  }
  return path;
}

export function watchdogBlockedLine(watchdog) {
  if (!watchdog) return null;
  assert(typeof watchdog.reading === "string" && watchdog.reading.length > 0, `watchdogBlockedLine reports the capture as ${JSON.stringify(watchdog.reading)}, the reading the tree walk reached, and a blank one would leave the operator a line with no verdict on it`);
  assert(watchdog.idleSecs === null || watchdog.idleSecs === undefined || Number.isFinite(watchdog.idleSecs), `watchdogBlockedLine reports ${JSON.stringify(watchdog.idleSecs)}s after the last stream line, and a stamp that is not a number would put a duration that is not a duration into the line that blocks a merge`);
  const artifact = watchdog.artifact ? `\`${watchdog.artifact}\`` : "artifact unwritten";
  const call = watchdog.lastToolCall ? `${watchdog.lastToolCall.name}(${bounded(scrubSecrets(watchdog.lastToolCall.args), 80)})` : "none observed";
  return `- watchdog capture: ${artifact} — ${watchdog.reading}; ${watchdog.idleSecs ?? "no"}s after the last stream line; last call ${call}`;
}

export function watchdogReportSection(night) {
  assert(night === null || night === undefined || night.watchdogs === undefined || Array.isArray(night.watchdogs), `watchdogReportSection renders ${JSON.stringify(night?.watchdogs)} as one line per capture, and a list that is not an array would have no length to test and no rows to render`);
  assert(night === null || night === undefined || night.watchdogs === undefined || night.watchdogs.every((w) => w === null || w === undefined || typeof w === "object"), `watchdogReportSection turns every capture of the night into a line, and a record that is not an object would throw in the line builder rather than render`);
  return [
    "## Watchdog captures",
    "",
    ...(night?.watchdogs?.length ? night.watchdogs.map((w) => watchdogReportLines(w)) : ["none"]),
    "",
  ];
}

export function watchdogReportLines(evidence) {
  assert(evidence.ticket === null || Number.isSafeInteger(Number(evidence.ticket)), `watchdogReportLines names the capture for ticket ${JSON.stringify(evidence.ticket)}, and a ticket that is not a number would name a run no one can look up`);
  assert(typeof evidence.at === "string", `watchdogReportLines dates the capture at ${JSON.stringify(evidence.at)}, the only time the line carries and the stamp the artifact file is named after`);
  const artifact = evidence.artifact ? `\`${evidence.artifact}\`` : "artifact unwritten";
  const call = evidence.lastToolCall ? `${evidence.lastToolCall.name}(${bounded(scrubSecrets(evidence.lastToolCall.args), 60)})` : "none";
  const idle = evidence.idleSecs == null ? "no line observed" : `${evidence.idleSecs}s`;
  const target = evidence.ticket === null ? evidence.mode : `#${evidence.ticket}`;
  return `- ${target} at ${evidence.at} — ${idle} after the last stream line, last call ${call}, ${evidence.reading}; ${artifact}`;
}
