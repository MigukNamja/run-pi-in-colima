import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";
import { bounded } from "./watchdogproc.mjs";

const NOTE_CALL_ARGS_MAX = 160;
const MAX_TREE_ROWS = 8;

export function redact(raw) {
  return String(raw ?? "")
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, "[redacted]")
    .replace(/((?:--?)?(?:token|password|secret|api[-_]?key)[= ])\S+/gi, "$1[redacted]");
}

function treeRows(snapshot) {
  if (!snapshot?.processes?.length) return ["- process tree: not observed"];
  return [
    "- process tree (pid / ppid / role / state / cpu delta / bytes written):",
    ...snapshot.processes.slice(0, MAX_TREE_ROWS).map((p) => {
      const cpu = p.cpuMsDelta == null ? "?" : `${p.cpuMsDelta}ms`;
      const bytes = p.writeBytesDelta == null ? "?" : `${p.writeBytesDelta}B`;
      return `  - ${p.pid} / ${p.ppid} / ${p.role} / ${p.state} / ${cpu} / ${bytes} — \`${bounded(redact(p.cmd), 180)}\``;
    }),
    snapshot.processes.length > MAX_TREE_ROWS ? `  - … ${snapshot.processes.length - MAX_TREE_ROWS} more processes in the artifact` : null,
  ].filter((line) => line !== null);
}

function fileRows(snapshot) {
  const files = [...(snapshot?.fdFiles ?? []), ...(snapshot?.newestFiles ?? [])];
  if (files.length === 0) return [];
  const seen = new Set();
  const rows = [];
  for (const f of files) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    rows.push(`  - \`${redact(f.path)}\` (${f.size}B, modified ${new Date(f.mtimeMs).toISOString()})`);
    if (rows.length >= 3) break;
  }
  return ["- recently modified files it held or the tree carried:", ...rows];
}

export function watchdogNote({ evidence, artifactRel = null }) {
  const call = evidence.lastToolCall
    ? `\`${evidence.lastToolCall.name}(${bounded(redact(evidence.lastToolCall.args), NOTE_CALL_ARGS_MAX)})\``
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
    evidence.sampleError ? `- sample error: ${bounded(redact(evidence.sampleError), 240)}` : null,
    "",
    "The full JSON artifact (including tool arguments and file tails) is machine-local under `.sandcastle/logs/`; this comment is the durable copy.",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function appendWatchdogNote({ outboxDir, evidence, artifactRel = null }) {
  if (evidence?.ticket == null) return null;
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
  const artifact = watchdog.artifact ? `\`${watchdog.artifact}\`` : "artifact unwritten";
  const call = watchdog.lastToolCall ? `${watchdog.lastToolCall.name}(${bounded(redact(watchdog.lastToolCall.args), 80)})` : "none observed";
  return `- watchdog capture: ${artifact} — ${watchdog.reading}; ${watchdog.idleSecs ?? "no"}s after the last stream line; last call ${call}`;
}

export function watchdogReportSection(night) {
  return [
    "## Watchdog captures",
    "",
    ...(night?.watchdogs?.length ? night.watchdogs.map((w) => watchdogReportLines(w)) : ["none"]),
    "",
  ];
}

export function watchdogReportLines(evidence) {
  const artifact = evidence.artifact ? `\`${evidence.artifact}\`` : "artifact unwritten";
  const call = evidence.lastToolCall ? `${evidence.lastToolCall.name}(${bounded(redact(evidence.lastToolCall.args), 60)})` : "none";
  const idle = evidence.idleSecs == null ? "no line observed" : `${evidence.idleSecs}s`;
  const target = evidence.ticket === null ? evidence.mode : `#${evidence.ticket}`;
  return `- ${target} at ${evidence.at} — ${idle} after the last stream line, last call ${call}, ${evidence.reading}; ${artifact}`;
}
