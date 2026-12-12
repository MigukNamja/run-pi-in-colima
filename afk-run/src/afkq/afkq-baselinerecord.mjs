import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { failedLabel } from "./afkq-baselinerange.mjs";
import { fitBlock, indented } from "./afkq-consoleline.mjs";

export const BASELINE_OVERRUN_TAG = "afk:baseline-overrun";

export const BASELINE_OVERRUN_TITLE = "AFK host baseline exceeds its 5-minute target";

export function baselineLine(fields) {
  return fitBlock(baselineText(fields));
}

function baselineText({ sha, verdict, durationSecs, failing, note, retried }) {
  const head = `==> AFK baseline: ${String(sha).slice(0, 12)} · ${verdict} · ${durationSecs}s`;
  if (verdict === "green") return head;
  if (verdict === "red-capability") return `${head} · ${failing?.actor ?? "host"} · ${failing?.step ?? "a step"} cannot run here: ${failing?.install ?? "unparsed"}`;
  if (verdict === "red-suite") return `${head} · failed: ${failing?.label ?? failedLabel({ domain: failing?.domain, steps: failing?.steps })}`;
  return `${head} · no verdict${retried ? " after one retry" : ""}${note ? `\n${indented(note)}` : ""}`;
}

export function writeRecordFile(path, rec) {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, path);
}

export function readOverrunRecord(path) {
  try {
    const rec = JSON.parse(readFileSync(path, "utf8"));
    if (rec && typeof rec === "object") {
      return { streak: Number.isFinite(rec.streak) ? rec.streak : 0, overruns: Array.isArray(rec.overruns) ? rec.overruns.slice(-2) : [] };
    }
  } catch {}
  return { streak: 0, overruns: [] };
}

export function clearOverrunStreak(path) {
  const rec = readOverrunRecord(path);
  if (rec.streak > 0 || rec.overruns.length > 0) writeRecordFile(path, { streak: 0, overruns: [] });
}

export function baselineOverrunBody(overruns) {
  return [
    `<!-- ${BASELINE_OVERRUN_TAG} -->`,
    "Two consecutive host baselines exceeded the 5-minute target. The target reports, never refuses — the nights proceeded; this issue asks for a decision: speed the baseline or raise the target (defaultBaselineGate in afk-run/src/afkqueue.mjs).",
    "",
    ...overruns.map((o) => `- ${o.ranAt} — ${String(o.sha ?? "").slice(0, 12)} — ${o.durationSecs}s (verdict ${o.verdict})`),
    "",
    "Each launch's full record lives in .sandcastle/host-baseline.json (machine-local).",
  ].join("\n");
}

export async function handleBaselineOverrun({ path, gh, record, targetSecs, errOut }) {
  const rec = readOverrunRecord(path);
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
