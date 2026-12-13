import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

function parseEvents(text) {
  assert(typeof text === "string", `parseEvents reads ${typeof text}, and its callers hand it the run.ndjson file read as text`);
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try { events.push(JSON.parse(line)); } catch { continue; }
  }
  assert(events.every((e) => e && typeof e === "object"), `parseEvents kept ${JSON.stringify(events)}, and a falsy or primitive JSON line would crash the type checks parseRun reads off each event`);
  return events;
}

function closeStep(steps, from, e) {
  assert(Number.isFinite(from), `closeStep closes step ${JSON.stringify(e.stepId)} from ${from}, and an unparseable start timestamp would write NaN seconds the table then rounds`);
  assert(Number.isFinite(Date.parse(e.ts)), `closeStep closes step ${JSON.stringify(e.stepId)} at ${JSON.stringify(e.ts)}, and an unparseable end timestamp would poison the step's window`);
  const s = steps.get(e.stepId) ?? { seconds: 0, windows: [] };
  s.seconds += (Date.parse(e.ts) - from) / 1000;
  s.windows.push([from, Date.parse(e.ts)]);
  steps.set(e.stepId, s);
  assert(s.seconds >= 0, `closeStep recorded ${s.seconds}s for step ${JSON.stringify(e.stepId)}, and a negative span would mean the end event predates the start it closed`);
}

function markSamples(s, samples) {
  assert(Array.isArray(samples), `markSamples marks step ${JSON.stringify(s)} against ${typeof samples}, and parseRun hands it the load-sample events it collected`);
  assert(Array.isArray(s.windows), `markSamples marks step ${JSON.stringify(s)} whose windows are ${typeof s.windows}, and closeStep only records a window once the step-end event pairs with a start`);
  const inside = samples.filter((m) => s.windows.some(([a, b]) => m.at >= a - 1000 && m.at <= b + 1000));
  s.sampled = inside.length > 0;
  s.contended = inside.some((m) => m.contended);
}

export function parseRun(text) {
  assert(typeof text === "string", `parseRun reads ${typeof text}, and its callers hand it the run.ndjson file read as text`);
  const open = new Map();
  const steps = new Map();
  const samples = [];
  for (const e of parseEvents(text)) {
    if (e.type === "load-sample") samples.push({ ...e, at: Date.parse(e.ts) });
    if (e.type === "step-start") open.set(e.stepId, Date.parse(e.ts));
    if (e.type === "step-end" && open.has(e.stepId)) {
      closeStep(steps, open.get(e.stepId), e);
      open.delete(e.stepId);
    }
  }
  assert(samples.every((m) => Number.isFinite(m.at)), `parseRun timed load sample ${JSON.stringify(samples)} at a non-finite moment, and an unparseable ts would mark every step unsampled`);
  for (const s of steps.values()) markSamples(s, samples);
  assert([...steps.values()].every((s) => Number.isFinite(s.seconds)), `parseRun timed step ${JSON.stringify([...steps.keys()])} at ${JSON.stringify([...steps.values()].map((s) => s.seconds))}, and a non-finite span would mean an unparseable timestamp got in`);
  return steps;
}

export function total(steps) {
  assert(steps instanceof Map, `total sums ${typeof steps}, and every caller hands it the steps map parseRun built`);
  let t = 0;
  for (const s of steps.values()) t += s.seconds;
  assert(Number.isFinite(t), `total summed the steps to ${t}, and a non-finite total would print a nonsense cell in the markdown table`);
  return t;
}

function cell(s) {
  assert(s === undefined || typeof s === "object", `cell renders ${typeof s}, and a step id missing from a run's map arrives as undefined the dash branch prints`);
  if (!s) return "-";
  assert(Number.isFinite(s.seconds), `cell renders step ${JSON.stringify(s)} at ${s.seconds}s, and a non-finite span would print NaN into the markdown table`);
  return `${Math.round(s.seconds)}s${s.contended ? " (contended)" : s.sampled ? "" : " (no load sample)"}`;
}

export function table(runs) {
  assert(Array.isArray(runs), `table renders ${typeof runs}, and the CLI hands it one entry per ndjson file it read`);
  assert(runs.every((r) => r.steps instanceof Map), `table renders run ${JSON.stringify(runs.map((r) => r.name))} whose steps are not the parseRun map, and cell reads every step out of that map`);
  const ids = [...new Set(runs.flatMap((r) => [...r.steps.keys()]))];
  const head = `| step | ${runs.map((r) => r.name).join(" | ")} |`;
  const rule = `|---|${runs.map(() => "---").join("|")}|`;
  const rows = ids.map((id) => `| ${id} | ${runs.map((r) => cell(r.steps.get(id))).join(" | ")} |`);
  const sum = `| **total** | ${runs.map((r) => `${Math.round(total(r.steps))}s`).join(" | ")} |`;
  return [head, rule, ...rows, sum].join("\n");
}

if (process.argv[1] && basename(process.argv[1]) === "steptimes.mjs") {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error("usage: node vito/cezar/steptimes.mjs <run.ndjson>...");
    process.exit(2);
  }
  const runs = files.map((f) => ({ name: basename(f, ".ndjson").slice(0, 8), steps: parseRun(readFileSync(f, "utf8")) }));
  console.log(table(runs));
}
