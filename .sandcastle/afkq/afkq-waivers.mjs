import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PROBE_WAIVER_FILE = "probe-waivers.json";

export function waiverToday(nowMs) {
  return new Date(typeof nowMs === "number" ? nowMs : Date.now()).toISOString().slice(0, 10);
}

export function waiverFile(text) {
  let file;
  try {
    file = JSON.parse(String(text));
  } catch {
    return { error: "the waiver file is not valid JSON" };
  }
  return Array.isArray(file?.waivers) ? { entries: file.waivers } : { error: "the waiver file has no waivers[] array" };
}

export function waiverRefusal(index, step, why) {
  return { index, step: typeof step === "string" && step ? step : null, why };
}

export function waiverEntryEmpty(w, field) {
  return w?.[field] === undefined || w?.[field] === null || w?.[field] === "";
}

export function waiverFromEntry(w, i, today) {
  const missing = ["step", "reason", "ticket", "expiry"].filter((f) => waiverEntryEmpty(w, f));
  if (missing.length > 0) return { refusal: waiverRefusal(i, w?.step, `missing ${missing.join(", ")}`) };
  if (!Number.isInteger(w.ticket) || w.ticket <= 0) return { refusal: waiverRefusal(i, w.step, `ticket ${JSON.stringify(w.ticket)} is not a positive integer`) };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(w.expiry)) return { refusal: waiverRefusal(i, w.step, `expiry ${JSON.stringify(w.expiry)} is not a YYYY-MM-DD date`) };
  if (w.expiry < today) return { refusal: waiverRefusal(i, w.step, `expired ${w.expiry} (today ${today})`) };
  return { waiver: { index: i, step: String(w.step), reason: String(w.reason), ticket: w.ticket, expiry: w.expiry } };
}

export function parseWaivers(text, { nowMs } = {}) {
  const today = waiverToday(nowMs);
  const file = waiverFile(text);
  if (file.error) return { waivers: [], refusals: [waiverRefusal(0, null, file.error)] };
  const waivers = [];
  const refusals = [];
  for (let i = 0; i < file.entries.length; i++) {
    const read = waiverFromEntry(file.entries[i], i, today);
    if (read.waiver) waivers.push(read.waiver);
    else refusals.push(read.refusal);
  }
  return { waivers, refusals };
}

export function waiverFileText(root) {
  try {
    return readFileSync(join(root, PROBE_WAIVER_FILE), "utf8");
  } catch {
    return null;
  }
}

export function probeHostWaiverRefusals(waivers, hostCensus) {
  const kept = [];
  const refusals = [];
  for (const w of waivers) {
    const host = hostCensus?.[w.step]?.outcome;
    if (host === "fail" || host === "capability") {
      refusals.push({ index: w.index, step: w.step, why: `excuses a host failure (host census: ${host}) — waivers are container-only` });
      continue;
    }
    if (host !== "pass") {
      refusals.push({ index: w.index, step: w.step, why: `the host has no pass for this step (host census: ${host ?? "absent"}) — a waiver excuses a container-only failure, so the host must have passed it` });
      continue;
    }
    kept.push(w);
  }
  return { waivers: kept, refusals };
}
