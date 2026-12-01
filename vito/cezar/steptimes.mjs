import { readFileSync } from "node:fs";
import { basename } from "node:path";

export function parseRun(text) {
  const open = new Map();
  const steps = new Map();
  const samples = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "load-sample") samples.push({ ...e, at: Date.parse(e.ts) });
    if (e.type === "step-start") open.set(e.stepId, Date.parse(e.ts));
    if (e.type === "step-end" && open.has(e.stepId)) {
      const from = open.get(e.stepId);
      open.delete(e.stepId);
      const s = steps.get(e.stepId) ?? { seconds: 0, windows: [] };
      s.seconds += (Date.parse(e.ts) - from) / 1000;
      s.windows.push([from, Date.parse(e.ts)]);
      steps.set(e.stepId, s);
    }
  }
  for (const s of steps.values()) {
    const inside = samples.filter((m) => s.windows.some(([a, b]) => m.at >= a - 1000 && m.at <= b + 1000));
    s.sampled = inside.length > 0;
    s.contended = inside.some((m) => m.contended);
  }
  return steps;
}

export function total(steps) {
  let t = 0;
  for (const s of steps.values()) t += s.seconds;
  return t;
}

function cell(s) {
  if (!s) return "-";
  return `${Math.round(s.seconds)}s${s.contended ? " (contended)" : s.sampled ? "" : " (no load sample)"}`;
}

export function table(runs) {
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
