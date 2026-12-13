import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PROBE_WAIVER_FILE = "probe-waivers.json";

export function waiverToday(nowMs) {
  assert(nowMs === undefined || Number.isFinite(nowMs), `waiverToday dated the expiry check at the clock reading ${JSON.stringify(nowMs)}, and every entry's expiry is a YYYY-MM-DD day compared against it — a clock that is not a finite millisecond count throws or answers a day no expiry can be weighed against`);
  assert(nowMs === undefined || nowMs >= 0, `waiverToday dated the waiver set at ${JSON.stringify(nowMs)} milliseconds, and a reading before the epoch lands the day in 1969, which every expiry is later than — the run would then refuse every waiver on a clock rather than on a failing step`);
  return new Date(typeof nowMs === "number" ? nowMs : Date.now()).toISOString().slice(0, 10);
}

export function waiverFile(text) {
  assert(typeof text === "string", `waiverFile parsed ${JSON.stringify(text)} as the text of the waiver document, and it hands that text straight to JSON.parse — anything that is not text would be parsed as its stringified form, so a document this run never read would decide which failing steps are excused`);
  let file;
  try {
    file = JSON.parse(String(text));
  } catch {
    return { error: "the waiver file is not valid JSON" };
  }
  return Array.isArray(file?.waivers) ? { entries: file.waivers } : { error: "the waiver file has no waivers[] array" };
}

export function waiverRefusal(index, step, why) {
  assert(Number.isInteger(index) && index >= 0, `waiverRefusal reported waiver ${JSON.stringify(index)} to the human as the entry the file refused, and the index is the position in the document's waivers[] — a value that is not a position names a waiver the file does not hold`);
  assert(typeof why === "string" && why.length > 0, `waiverRefusal carried ${JSON.stringify(why)} as the reason no waiver is honoured, and the queue prints that sentence to errOut as the whole diagnosis — a refusal with no reason reports a refused waiver and says nothing`);
  return { index, step: typeof step === "string" && step ? step : null, why };
}

export function waiverEntryEmpty(w, field) {
  assert(["step", "reason", "ticket", "expiry"].includes(field), `waiverEntryEmpty was asked whether a waiver row is missing ${JSON.stringify(field)}, and the four fields it is ever asked about are the ones waiverFromEntry requires of every entry — a field outside that set reads as missing on every row and refuses every waiver in the file`);
  assert(typeof field === "string" && field.length > 0, `waiverEntryEmpty looked the field ${JSON.stringify(field)} up in the waiver row, and a field name that is not the text a row's key is would answer "empty" for a field the entry does carry`);
  return w?.[field] === undefined || w?.[field] === null || w?.[field] === "";
}

export function waiverFromEntry(w, i, today) {
  assert(Number.isInteger(i) && i >= 0, `waiverFromEntry read waiver ${JSON.stringify(i)} out of the document's waivers[], and the index it reports a refusal by is that position — a value that is not a position refuses a waiver the file does not hold`);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(today), `waiverFromEntry weighed every entry's expiry against the day ${JSON.stringify(today)}, and the comparison is lexical — a day that is not zero-padded YYYY-MM-DD sorts against a date wrongly, so live waivers read as expired or dead ones as live`);
  const missing = ["step", "reason", "ticket", "expiry"].filter((f) => waiverEntryEmpty(w, f));
  if (missing.length > 0) return { refusal: waiverRefusal(i, w?.step, `missing ${missing.join(", ")}`) };
  if (!Number.isInteger(w.ticket) || w.ticket <= 0) return { refusal: waiverRefusal(i, w.step, `ticket ${JSON.stringify(w.ticket)} is not a positive integer`) };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(w.expiry)) return { refusal: waiverRefusal(i, w.step, `expiry ${JSON.stringify(w.expiry)} is not a YYYY-MM-DD date`) };
  if (w.expiry < today) return { refusal: waiverRefusal(i, w.step, `expired ${w.expiry} (today ${today})`) };
  return { waiver: { index: i, step: String(w.step), reason: String(w.reason), ticket: w.ticket, expiry: w.expiry } };
}

export function parseWaivers(text, { nowMs } = {}) {
  assert(typeof text === "string", `parseWaivers read ${JSON.stringify(text)} as the waiver document's text and passed it to waiverFile, and anything that is not text would be parsed as its stringified form — a document this run never read would decide which failing steps are excused`);
  assert(nowMs === undefined || Number.isFinite(nowMs), `parseWaivers dated the expiry check from the clock ${JSON.stringify(nowMs)} its caller injected, and the day it derives is what every entry's expiry is weighed against — a clock that is not a finite millisecond count answers no day at all`);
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
  assert(typeof root === "string", `waiverFileText read the waiver set at ${JSON.stringify(root)}, and a root that is not a string would be joined onto the file name as its stringified form, so the set of some other directory would excuse this tree's failures`);
  assert(root.length > 0, `waiverFileText read the waiver set at an empty root, and an empty root resolves probe-waivers.json against the launcher's working directory rather than the tree — a tree with no waiver set would look exactly like one whose set the run could not read`);
  try {
    return readFileSync(join(root, PROBE_WAIVER_FILE), "utf8");
  } catch {
    return null;
  }
}

export function probeHostWaiverRefusals(waivers, hostCensus) {
  assert(Array.isArray(waivers), `probeHostWaiverRefusals walked ${JSON.stringify(waivers)} as the waivers the document declared, and it keeps or refuses each in turn — a list that is not one would be walked as its characters, and a set of waivers would survive as none`);
  assert(waivers.every((w) => typeof w.step === "string" && w.step.length > 0), `probeHostWaiverRefusals looked up the host census under ${JSON.stringify(waivers.map((w) => w.step))}, and the census is keyed by probe step name — a waiver whose step is not that name matches no census entry and is refused as unhosted even though the host passed the step`);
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
