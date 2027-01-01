import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { failedLabel } from "./afkq-baselinerange.mjs";
import { fitBlock, indented } from "./afkq-consoleline.mjs";

export const BASELINE_OVERRUN_TAG = "afk:baseline-overrun";

export const BASELINE_OVERRUN_TITLE = "AFK host baseline exceeds its 5-minute target";

export function baselineLine(fields) {
  assert(typeof fields === "object", `baselineLine renders the host baseline's one console line from the ${typeof fields} the run's baseline came back as`);
  const line = fitBlock(baselineText(fields));
  assert(typeof line === "string", `baselineLine hands the console a ${typeof line} line for the baseline`);
  return line;
}

function baselineText({ sha, verdict, durationSecs, failing, note, retried }) {
  assert(typeof durationSecs === "number", `baselineText reports the host baseline as having taken ${JSON.stringify(durationSecs)}s against its target`);
  assert(typeof verdict === "string", `baselineText reports the host baseline's ${JSON.stringify(verdict)} verdict`);
  const head = `==> AFK baseline: ${String(sha).slice(0, 12)} · ${verdict} · ${durationSecs}s`;
  if (verdict === "green") return head;
  if (verdict === "red-capability") return `${head} · ${failing?.actor ?? "host"} · ${failing?.step ?? "a step"} cannot run here: ${failing?.install ?? "unparsed"}`;
  if (verdict === "red-suite") return `${head} · failed: ${failing?.label ?? failedLabel({ domain: failing?.domain, steps: failing?.steps })}`;
  return `${head} · no verdict${retried ? " after one retry" : ""}${note ? `\n${indented(note)}` : ""}`;
}

export function writeRecordFile(path, rec) {
  assert(typeof path === "string", `writeRecordFile writes the run's record to ${JSON.stringify(path)}, tmp then rename, so a crash mid-write never leaves a half record`);
  assert(typeof rec === "object", `writeRecordFile writes the ${typeof rec} record the run built`);
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, path);
}

export function readOverrunRecord(root, path) {
  assert(typeof path === "string", `readOverrunRecord reads the baseline-overrun streak out of ${JSON.stringify(path)}`);
  assert(typeof path === "string" && path.length > 0, `readOverrunRecord needs a named file: an empty path would read the workdir`);
  const full = resolve(root, path);
  assert(full === root || full.startsWith(root + sep), `readOverrunRecord reads the baseline-overrun streak at ${JSON.stringify(path)}, resolved under ${JSON.stringify(root)}, and a streak file outside that tree is not this run's`);
  try {
    const rec = JSON.parse(readFileSync(full, "utf8"));
    if (rec && typeof rec === "object") {
      return { streak: Number.isFinite(rec.streak) ? rec.streak : 0, overruns: Array.isArray(rec.overruns) ? rec.overruns.slice(-2) : [] };
    }
  } catch (e) {
    if (e?.code !== "ENOENT" && !(e instanceof SyntaxError)) throw e;
  }
  return { streak: 0, overruns: [] };
}

export function clearOverrunStreak(root, path) {
  const rec = readOverrunRecord(root, path);
  assert(typeof path === "string", `clearOverrunStreak erases the streak at ${JSON.stringify(path)} when a baseline came back inside its target`);
  assert(typeof rec.streak === "number", `clearOverrunStreak read the streak on disk as ${JSON.stringify(rec.streak)}`);
  if (rec.streak > 0 || rec.overruns.length > 0) writeRecordFile(path, { streak: 0, overruns: [] });
}

export function baselineOverrunBody(overruns) {
  assert(Array.isArray(overruns), `baselineOverrunBody lists the ${typeof overruns} overrun pairs the streak file kept, so the issue can ask for a decision`);
  assert(overruns.length > 0, `baselineOverrunBody asks for a decision on the baseline's runtime with ${JSON.stringify(overruns.length)} pairs of evidence`);
  return [
    `<!-- ${BASELINE_OVERRUN_TAG} -->`,
    "Two consecutive host baselines exceeded the 5-minute target. The target reports, never refuses — the nights proceeded; this issue asks for a decision: speed the baseline or raise the target (defaultBaselineGate in afk-run/src/afkqueue.mjs).",
    "",
    ...overruns.map((o) => `- ${o.ranAt} — ${String(o.sha ?? "").slice(0, 12)} — ${o.durationSecs}s (verdict ${o.verdict})`),
    "",
    "Each launch's full record lives in .sandcastle/host-baseline.json (machine-local).",
  ].join("\n");
}

export async function handleBaselineOverrun({ root, path, gh, record, targetSecs, errOut }) {
  assert(typeof targetSecs === "number", `handleBaselineOverrun counts an overrun against the ${JSON.stringify(targetSecs)}s target the baseline gate allows`);
  assert(typeof gh === "function", `handleBaselineOverrun files the overrun issue through ${JSON.stringify(typeof gh)}, and overruns are counted, never refused`);
  const rec = readOverrunRecord(root, path);
  rec.streak += 1;
  rec.overruns = [...rec.overruns, { ranAt: record.ranAt, sha: record.sha, durationSecs: record.durationSecs, verdict: record.verdict }].slice(-2);
  writeRecordFile(path, rec);
  errOut.write(`AFK queue: the host baseline took ${record.durationSecs}s — over the ${targetSecs}s target (streak ${rec.streak}); overruns are counted, never refused.\n`);
  if (rec.streak < 2) return;
  try {
    const raw = await gh(["issue", "list", "--state", "open", "--limit", "200", "--json", "number,body"]);
    const bugs = JSON.parse(raw);
    const existing = Array.isArray(bugs) ? bugs.find((b) => typeof b?.body === "string" && b.body.includes(BASELINE_OVERRUN_TAG)) : null;
    const body = baselineOverrunBody(rec.overruns);
    if (existing) {
      await gh(["issue", "comment", String(existing.number), "--body", body]);
      errOut.write(`AFK queue: added the latest overrun pair to the open issue #${existing.number}.\n`);
    } else {
      const created = await gh(["issue", "create", "--title", BASELINE_OVERRUN_TITLE, "--body", body, "--label", "ready-for-human"]);
      const number = Number(String(created).match(/issues\/(\d+)/)?.[1]);
      errOut.write(`AFK queue: filed the baseline-overrun issue ${Number.isFinite(number) ? `#${number}` : "(number unresolved)"} — two consecutive baselines over the 5-minute target.\n`);
    }
  } catch (e) {
    errOut.write(`AFK queue: the baseline-overrun issue could not be filed (${e?.message ?? e}) — the streak is kept and retries on the next over-target baseline.\n`);
    return;
  }
  try {
    writeRecordFile(path, { streak: 0, overruns: [] });
  } catch (e) {
    errOut.write(`AFK queue: the baseline-overrun issue is on the tracker, but the streak could not be cleared at ${path} (${e?.message ?? e}) — it stays at ${rec.streak} and the next over-target baseline adds another note to the same issue.\n`);
  }
}
