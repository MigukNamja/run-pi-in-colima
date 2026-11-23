import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const WAIT_FRACTION = 0.25;
export const TEST_FRACTION = 0.5;
export const SLOWEST = 20;
const DEFAULT_DEADLINE_MS = 120000;

const readLines = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });

const readKind = (dir, test) => (existsSync(dir) ? readdirSync(dir).filter(test).sort().flatMap((f) => readLines(join(dir, f)).map((r) => ({ ...r, source: f }))) : []);

export function load(dir) {
  return {
    run: readKind(dir, (f) => f === "run.ndjson"),
    files: readKind(dir, (f) => f === "files.ndjson"),
    tests: readKind(dir, (f) => f.endsWith(".tests.ndjson")),
    waits: readKind(dir, (f) => f.startsWith("waits.")),
  };
}

export function deadlineMs(run) {
  const header = run.find((r) => r.ev === "run");
  const m = /(\d+)/.exec(String(header?.deadline ?? ""));
  return m ? Number(m[1]) : DEFAULT_DEADLINE_MS;
}

export function classify(rec, { watchdog = false } = {}) {
  if (rec.signal) return "crash/signal";
  if (rec.failureType === "testTimeoutFailure") return "deadline-hit";
  if (rec.failureType === "cancelledByParent" && watchdog) return "watchdog-kill";
  if (rec.code === "ERR_TEST_FAILURE" && rec.exitCode) return "crash/signal";
  return "assertion";
}

export function reds({ run, files, tests }) {
  const watchdog = run.some((r) => r.ev === "watchdog");
  const failed = tests.filter((t) => t.ev === "fail").map((t) => ({ file: t.file, name: t.name, class: classify(t, { watchdog }) }));
  const ended = new Set(files.filter((f) => f.ev === "file-end").map((f) => f.file));
  const killed = watchdog ? files.filter((f) => f.ev === "file-start" && !ended.has(f.file)).map((f) => ({ file: f.file, name: "(file still running)", class: "watchdog-kill" })) : [];
  return [...failed, ...killed];
}

export function overBudgetWaits(waits) {
  return waits
    .filter((w) => w.budgetMs > 0 && w.waitedMs > w.budgetMs * WAIT_FRACTION)
    .map((w) => ({ what: w.what, outcome: w.outcome, waitedMs: w.waitedMs, budgetMs: w.budgetMs, pct: Math.round((w.waitedMs / w.budgetMs) * 100) }))
    .sort((a, b) => b.pct - a.pct);
}

export function slowTests(tests, deadline) {
  const rows = tests.filter((t) => t.durationMs > 0).map((t) => ({ file: t.file, name: t.name, durationMs: t.durationMs }));
  rows.sort((a, b) => b.durationMs - a.durationMs);
  return { nearDeadline: rows.filter((r) => r.durationMs > deadline * TEST_FRACTION), slowest: rows.slice(0, SLOWEST) };
}

export function maxInFlight({ files, tests }) {
  const shardOf = new Map(tests.map((t) => [t.file, t.source.split(".")[0]]));
  const starts = new Map(files.filter((f) => f.ev === "file-start").map((f) => [f.file, Date.parse(f.t)]));
  const edges = {};
  for (const f of files.filter((x) => x.ev === "file-end")) {
    const shard = shardOf.get(f.file);
    if (!shard || !starts.has(f.file)) continue;
    (edges[shard] ??= []).push([starts.get(f.file), 1], [Date.parse(f.t), -1]);
  }
  const out = {};
  for (const [shard, list] of Object.entries(edges)) {
    list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let live = 0;
    out[shard] = list.reduce((max, [, d]) => Math.max(max, (live += d)), 0);
  }
  return out;
}

const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map((c) => String(c).replaceAll("|", "\\|")).join(" | ")} |`)];

function redLines(list) {
  if (!list.length) return ["_No reds recorded._"];
  return list.map((r) => `- ${r.class}: ${r.file ?? "?"} — ${r.name}`);
}

function waitSection(data) {
  if (!data.waits.length) return [];
  const rows = overBudgetWaits(data.waits);
  const body = rows.length ? table(["wait", "outcome", "waited ms", "budget ms", "% of budget"], rows.map((w) => [w.what, w.outcome, w.waitedMs, w.budgetMs, w.pct])) : [`_None over ${WAIT_FRACTION * 100}% of budget._`];
  return ["", `### Waits over ${WAIT_FRACTION * 100}% of their budget`, "", ...body];
}

export function render(data) {
  const deadline = deadlineMs(data.run);
  const { nearDeadline, slowest } = slowTests(data.tests, deadline);
  const flight = Object.entries(maxInFlight(data)).sort();
  const testRows = (rows) => table(["test", "file", "ms"], rows.map((t) => [t.name, t.file, t.durationMs]));
  return [
    "## Near-miss report",
    "",
    "### Reds",
    "",
    ...redLines(reds(data)),
    ...waitSection(data),
    "",
    `### Tests over ${TEST_FRACTION * 100}% of the ${deadline / 1000}s deadline`,
    "",
    ...(nearDeadline.length ? testRows(nearDeadline) : ["_None._"]),
    "",
    `### ${SLOWEST} slowest tests`,
    "",
    ...(slowest.length ? testRows(slowest) : ["_No test records._"]),
    "",
    "### Max in-flight files per shard",
    "",
    ...(flight.length ? table(["shard", "max in-flight"], flight) : ["_No file records._"]),
    "",
  ].join("\n");
}

export function main(env = process.env, out = process.stdout) {
  const dir = env.SUITE_TELEMETRY_DIR;
  if (!dir) return 0;
  const text = render(load(dir));
  out.write(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  return 0;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  try {
    process.exitCode = main();
  } catch (e) {
    process.stderr.write(`near-miss-report: ${e.message}\n`);
    process.exitCode = 0;
  }
}
