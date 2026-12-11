import { appendFileSync } from "node:fs";
import { gitOut } from "../afkgit.mjs";
import { fitBlock, indented } from "./afkq-consoleline.mjs";

export const PROBE_HOST_QUALIFIER = "@host-macos";

export const PROBE_CONTAINER_QUALIFIER = "@container-linux";

export async function probeExecBounded({ sandbox, argv, timeoutSecs, logPath }) {
  const q = (a) => (/^[A-Za-z0-9_/.=:-]+$/.test(String(a)) ? String(a) : `'${String(a).replaceAll("'", `'\\''`)}'`);
  const command = ["CI=true", ...argv].map(q).join(" ") + " 2>&1";
  const started = performance.now();
  let timedOut = false;
  let logError = null;
  const timer = setTimeout(() => {
    timedOut = true;
    sandbox.close().catch(() => {});
  }, timeoutSecs * 1000);
  try {
    const r = await sandbox.exec(command, {
      onLine: (line) => {
        try {
          appendFileSync(logPath, `${line}\n`);
        } catch (e) {
          logError ??= e?.message ?? String(e);
        }
      },
    });
    return { status: r.exitCode, timedOut, error: null, ...(logError && { logError }), durationSecs: Math.round((performance.now() - started) / 1000) };
  } catch (e) {
    return { status: -1, timedOut, error: e?.message ?? String(e), ...(logError && { logError }), durationSecs: Math.round((performance.now() - started) / 1000) };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeTeardown({ handle, branch, root }) {
  let closeError = null;
  try {
    if (handle) await handle.close();
  } catch (e) {
    closeError = e?.message ?? String(e);
  }
  if (branch && gitOut(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], root)) gitOut(["branch", "-D", branch], root);
  return closeError ? { closeError } : {};
}

export function probeLine(fields) {
  return fitBlock(probeText(fields));
}

function probeText({ sha, verdict, durationSecs, consumed, unwaivered, retried, note }) {
  const head = `==> AFK probe: ${String(sha).slice(0, 12)} · ${verdict} · ${durationSecs}s`;
  if (verdict === "green") return head;
  if (verdict === "green-modulo-waivers") return `${head} · waived: ${consumed.map((w) => w.step).join(", ")}`;
  if (verdict === "red") return `${head} · failed: ${unwaivered.map((f) => f.step).join(", ") || "suite"}`;
  return `${head} · no verdict${retried ? " after one retry" : ""}${note ? `\n${indented(note)}` : ""}`;
}

export function attemptCountText(n) {
  return `${n} attempt${n === 1 ? "" : "s"}`;
}

export function probeArtifactBaselineLine(b) {
  if (!b) return "host baseline: unavailable";
  return `host baseline: \`${b.verdict}${PROBE_HOST_QUALIFIER}\` in ${b.durationSecs}s — record \`${b.record}\``;
}

export function probeArtifactDifferentialRows(differential) {
  return ["| step | host | container | reading |", "|---|---|---|---|", ...differential.map((d) => `| ${d.step} | ${d.host} | ${d.container} | ${d.bucket} |`)];
}

export function probeArtifactWaiverLines(consumed) {
  if (consumed.length === 0) return ["none — the probe's green is waiver-free"];
  return consumed.map((w) => `- \`${w.step}\` (${w.outcome}) — ${w.reason} (#${w.ticket}, expires ${w.expiry})`);
}

export function probeArtifactRefusalLines(refusals) {
  if (refusals.length === 0) return ["none"];
  return refusals.map((r) => `- entry ${r.index}${r.step ? ` (\`${r.step}\`)` : ""}: ${r.why} — refused waivers are not honored; the step's failure counts`);
}

export function probeArtifact({ sha, record }) {
  const lines = [
    `# AFK container probe — ${String(sha).slice(0, 12)}`,
    "",
    `verdict: \`${record.verdict}${PROBE_CONTAINER_QUALIFIER}\``,
    probeArtifactBaselineLine(record.baseline),
    `container probe: ${record.durationSecs}s (bound ${record.boundSecs}s, ${attemptCountText(record.attempts.length)})`,
    "",
    `## Differential — host${PROBE_HOST_QUALIFIER} vs container${PROBE_CONTAINER_QUALIFIER}, per step`,
    "",
    ...probeArtifactDifferentialRows(record.differential),
    "",
    "## Waivers consumed",
    "",
    ...probeArtifactWaiverLines(record.waivers.consumed),
    "",
    "## Waiver refusals (read-time)",
    "",
    ...probeArtifactRefusalLines(record.waivers.refusals),
    "",
  ];
  if (record.failing.length > 0) lines.push(`unwaivered failures: ${record.failing.map((f) => f.step).join(", ")}`);
  lines.push(`raw transcripts: ${record.logs.length > 0 ? record.logs.join(", ") : "(none kept)"}`);
  lines.push("");
  return lines.join("\n");
}
