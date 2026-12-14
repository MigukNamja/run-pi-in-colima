import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { gitOut } from "../afkgit.mjs";
import { fitBlock, indented } from "./afkq-consoleline.mjs";

export const PROBE_HOST_QUALIFIER = "@host-macos";

export const PROBE_CONTAINER_QUALIFIER = "@container-linux";

export async function probeExecBounded({ sandbox, argv, timeoutSecs, logPath }) {
  assert(typeof sandbox.exec === "function", `probeExecBounded runs the container probe's command through sandbox.exec and reads the probe's verdict off the exit code it answers, and it was handed a ${typeof sandbox} handle`);
  assert(Array.isArray(argv), `probeExecBounded builds the container probe's command out of the ${typeof argv} it was handed as the gate's argv; the probe's verdict is a claim about that command running, so a gate that is not a list runs no command at all`);
  const started = performance.now();
  let timedOut = false;
  let logError = null;
  const timer = setTimeout(() => {
    timedOut = true;
    sandbox.close().catch(() => {});
  }, timeoutSecs * 1000);
  try {
    const q = (a) => {
      const text = String(a);
      const token = (/^[A-Za-z0-9_/.=:-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`);
      assert(token.length > 0, `q quoted the probe gate's argv entry ${JSON.stringify(a)} into an empty word, which would let the shell shift the gate's flags left and run the probe as something other than the command the gate names`);
      assert(!token.includes("\n"), `q quoted the probe gate's argv entry ${JSON.stringify(a)} across a line break; the probe's command is one shell line, and a break in it would end the probe and start a second command nobody asked for`);
      return token;
    };
    const command = ["CI=true", ...argv].map(q).join(" ") + " 2>&1";
    const r = await sandbox.exec(command, {
      onLine: (line) => {
        try {
          appendFileSync(logPath, `${line}\n`);
        } catch (e) {
          logError ??= e?.message ?? String(e);
        }
      },
    });
    clearTimeout(timer);
    return { status: r.exitCode, timedOut, error: null, ...(logError && { logError }), durationSecs: Math.round((performance.now() - started) / 1000) };
  } catch (e) {
    clearTimeout(timer);
    return { status: -1, timedOut, error: e?.message ?? String(e), ...(logError && { logError }), durationSecs: Math.round((performance.now() - started) / 1000) };
  }
}

export async function probeTeardown({ handle, branch, root }) {
  assert(handle === null || typeof handle.close === "function", `probeTeardown closes the probe's container through handle.close() and records what it could not close; the ${typeof handle} it was handed would leave the probe's container running after the launch moved on`);
  assert(typeof root === "string" && root.length > 0, `probeTeardown deletes the probe's branch ${JSON.stringify(branch)} with git under ${JSON.stringify(root)}, and a teardown run outside a worktree would leave the probe's branch behind for the next launch to base on`);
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
  assert(typeof fields.sha === "string" && fields.sha.length > 0, `probeLine heads the probe's one-line banner with the first 12 characters of ${JSON.stringify(fields.sha)}, the tree the container ran on, and an empty sha heads the banner with no tree at all`);
  assert(fields.consumed === undefined || Array.isArray(fields.consumed), `probeLine names the waivers the probe consumed on the green-modulo-waivers banner, and the ${typeof fields.consumed} it was handed would throw where the banner should name them`);
  return fitBlock(probeText(fields));
}

function probeText({ sha, verdict, durationSecs, consumed, unwaivered, retried, note }) {
  assert(verdict !== "green-modulo-waivers" || Array.isArray(consumed), `the green-modulo-waivers banner lists the steps a waiver covered (${JSON.stringify(consumed)}), and a consumed set that is not a list would throw where the banner should name them`);
  assert(verdict !== "red" || Array.isArray(unwaivered), `the red banner names the steps that stayed red (${JSON.stringify(unwaivered)}), and a failing set that is not a list would throw where the operator needs the names`);
  const head = `==> AFK probe: ${String(sha).slice(0, 12)} · ${verdict} · ${durationSecs}s`;
  if (verdict === "green") return head;
  if (verdict === "green-modulo-waivers") return `${head} · waived: ${consumed.map((w) => w.step).join(", ")}`;
  if (verdict === "red") return `${head} · failed: ${unwaivered.map((f) => f.step).join(", ") || "suite"}`;
  return `${head} · no verdict${retried ? " after one retry" : ""}${note ? `\n${indented(note)}` : ""}`;
}

export function attemptCountText(n) {
  assert(Number.isInteger(n) && n >= 0, `attemptCountText prints the probe's attempt count as ${JSON.stringify(n)} on the artifact's container line, and a count that is not a whole number reads as a probe that ran a fraction of a time`);
  assert(n <= 2, `the probe's attempt loop stops after two runs, so ${JSON.stringify(n)} attempts on the artifact means the record's attempts array is not what the probe ran`);
  return `${n} attempt${n === 1 ? "" : "s"}`;
}

export function probeArtifactBaselineLine(b) {
  assert(b === null || b === undefined || typeof b.verdict === "string", `the artifact's host line prints the host baseline's verdict beside its host qualifier, and the baseline ${JSON.stringify(b)} carries no verdict to print — the operator would read an empty verdict for the tree the container is compared against`);
  assert(b === null || b === undefined || typeof b.record === "string", `the artifact's host line names the record the host baseline lives in, and a baseline that names no record sends the reader looking for a file that is not there`);
  if (!b) return "host baseline: unavailable";
  return `host baseline: \`${b.verdict}${PROBE_HOST_QUALIFIER}\` in ${b.durationSecs}s — record \`${b.record}\``;
}

export function probeArtifactDifferentialRows(differential) {
  assert(Array.isArray(differential), `probeArtifactDifferentialRows renders the artifact's host-versus-container table off the ${typeof differential} the probe recorded, and that table is the only place the two runs are compared step by step`);
  assert(differential.every((d) => typeof d.step === "string"), `every row of the differential table is named by the step it compares, and a row under no step tells the reader which half of the tree disagreed nowhere`);
  return ["| step | host | container | reading |", "|---|---|---|---|", ...differential.map((d) => `| ${d.step} | ${d.host} | ${d.container} | ${d.bucket} |`)];
}

export function probeArtifactWaiverLines(consumed) {
  assert(Array.isArray(consumed), `probeArtifactWaiverLines prints the artifact's consumed-waiver section off the ${typeof consumed} the probe scored its failures against, and that section is the record that a green was earned rather than assumed`);
  assert(consumed.every((w) => typeof w.step === "string"), `every consumed waiver names the step it excused, and a waiver with no step reads as a green the operator cannot trace back to the failure it covered`);
  if (consumed.length === 0) return ["none — the probe's green is waiver-free"];
  return consumed.map((w) => `- \`${w.step}\` (${w.outcome}) — ${w.reason} (#${w.ticket}, expires ${w.expiry})`);
}

export function probeArtifactRefusalLines(refusals) {
  assert(Array.isArray(refusals), `probeArtifactRefusalLines prints the artifact's read-time refusal section off the ${typeof refusals} the waiver parse produced, and a refusal the artifact omits reads as a waiver that was honored`);
  assert(refusals.every((r) => typeof r.why === "string"), `every refusal says why the waiver was refused, and a refusal with no reason tells the operator only that something was dropped`);
  if (refusals.length === 0) return ["none"];
  return refusals.map((r) => `- entry ${r.index}${r.step ? ` (\`${r.step}\`)` : ""}: ${r.why} — refused waivers are not honored; the step's failure counts`);
}

export function probeArtifact({ sha, record }) {
  assert(typeof sha === "string" && sha.length > 0, `the artifact's title names the commit the container probe ran on (${String(sha).slice(0, 12)}) and the launch reads it back beside the record, and a title with no sha cannot be tied to a tree`);
  assert(Array.isArray(record.differential) && Array.isArray(record.failing) && Array.isArray(record.logs), `the artifact prints the differential table, the unwaivered failures and the transcripts off the record the probe wrote, and a field that is not a list would throw where the artifact should print its empty case`);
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
